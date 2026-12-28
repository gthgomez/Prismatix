// metered_call.ts - The metered provider-dispatch boundary (PX03).
//
// Every provider invocation that should be counted goes through runMeteredCall.
// It durably records a model_calls row BEFORE the dispatch, invokes the
// dispatch function, then updates that SAME row with the served model and the
// normalized usage/cost. Identity comes from
// (execution_id, stage, participant, attempt_number), so two distinct provider
// calls always produce two rows even when their token counts are identical,
// while a retry of the same accounting event dedupes to one row.
//
// FAIL-CLOSED ACCOUNTING:
//   * A missing or unknown usage/price never produces a `settled` receipt and
//     never fabricates `$0`; it stays `pending` with a durable reconciliation
//     job.
//   * If the PRE-dispatch call row cannot be written, the provider call is NOT
//     dispatched (an unaccountable call is worse than a failed request); the
//     caller receives MeteredCallAccountingError and a durable job is enqueued.
//   * A POST-dispatch settle failure must not block an already-streaming answer,
//     but it never looks like a successful settlement (the row stays `pending`).

import {
  enqueueReconciliation,
  recordModelCall,
  type CostStatus,
  type ExecutionRecord,
  type ExecutionStoreClient,
  type RecordModelCallInput,
} from './execution_store.ts';
import type { ExecutionOutputBudget } from './admission.ts';
import { normalizeUsage, type NormalizedUsage } from './usage.ts';
import type { ServingRoute } from '../_shared/serving_routes.ts';

export type { NormalizedUsage } from './usage.ts';

const TOKENS_PER_MILLION = 1_000_000;

// ============================================================================
// TYPES
// ============================================================================

// Thrown when a provider call cannot be accounted for. Callers MUST treat this
// as a request failure and MUST NOT have dispatched the provider call.
export class MeteredCallAccountingError extends Error {
  readonly executionId: string;
  readonly kind: string;

  constructor(executionId: string, kind: string, message?: string) {
    super(message ?? `metered_call_accounting_error: ${kind}`);
    this.name = 'MeteredCallAccountingError';
    this.executionId = executionId;
    this.kind = kind;
  }
}

/** A dispatch authorization rejected before any upstream call could be made. */
export class MeteredDispatchNotSentError extends Error {
  constructor(readonly dispatchError: unknown) {
    super('provider_dispatch_not_sent');
  }
}

// Server-supplied authoritative price snapshot. Callers cannot choose their own
// prices: this object is produced by the router's pricing registry, never by a
// client request.
export interface PriceSnapshot {
  pricingVersion?: string;
  inputRatePer1M?: number;
  outputRatePer1M?: number;
  thinkingRatePer1M?: number;
  cachedReadRatePer1M?: number;
  cachedWriteRatePer1M?: number;
  requestUsd?: number;
  billingArrangement?: ServingRoute['tariff']['billing'];
  tariffSource?: string;
  servingRouteId?: string;
  upstreamId?: string;
  canonicalId?: string;
  upstreamProtocol?: ServingRoute['protocol'];
}

export function priceSnapshotForRoute(route: ServingRoute): PriceSnapshot {
  const { tariff } = route;
  return {
    pricingVersion: tariff.version, tariffSource: tariff.source,
    billingArrangement: tariff.billing, servingRouteId: route.id, upstreamProtocol: route.protocol,
    upstreamId: route.upstreamId, canonicalId: route.canonicalId,
    inputRatePer1M: tariff.inputPerMillion, outputRatePer1M: tariff.outputPerMillion,
    thinkingRatePer1M: tariff.reasoningPerMillion ?? tariff.outputPerMillion,
    cachedReadRatePer1M: tariff.cachedReadPerMillion,
    cachedWriteRatePer1M: tariff.cachedWritePerMillion,
    requestUsd: tariff.requestUsd,
  };
}

/** Model substitution is not evidence that the selected tariff still applies.
 * Only accept identifiers in the server's route inventory. Legacy snapshots
 * have no route binding and retain their original settlement semantics. */
export function matchesTariff(snapshot: PriceSnapshot | null | undefined, model: string | null | undefined): boolean {
  if (!snapshot?.servingRouteId || model == null) return true;
  return model.length > 0 && (model === snapshot.upstreamId || model === snapshot.canonicalId);
}

// Only documented provider response headers are correlation evidence. Never
// keep a client header, an error payload, or a gateway's arbitrary identifier.
export function providerRequestId(provider: ServingRoute['provider'], headers: Headers): string | null {
  const value = provider === 'openai' ? headers.get('x-request-id')
    : provider === 'anthropic' ? headers.get('request-id') : null;
  return value && /^req_[A-Za-z0-9_-]{1,124}$/.test(value) ? value : null;
}

export interface MeteredDispatchResult<T> {
  result: T;
  servedModel?: string | null;
  upstreamRequestId?: string | null;
  usage?: NormalizedUsage | null;
  status?: string | null;
}

export interface RunMeteredCallInput {
  store: ExecutionStoreClient;
  execution: ExecutionRecord;
  stage: string;
  participant: string;
  attemptNumber?: number;
  requestedModel?: string | null;
  resolvedModel?: string | null;
  priceSnapshot?: PriceSnapshot | null;
  // When true, skip the post-dispatch record: a streaming caller settles this
  // call itself (from a teed usage stream) after the response body is consumed.
  // The pre-dispatch row is still written first, so the call is never unmetered.
  deferSettlement?: boolean;
  isFinalized?: () => boolean;
}

// Per-dispatch metering context threaded from a request handler into every
// provider invocation. `attemptNumber` is allocated per (stage, participant) by
// a factory so each actual dispatch gets a distinct ledger identity.
export interface MeteredCallContext {
  store: ExecutionStoreClient;
  execution: ExecutionRecord;
  stage: string;
  participant: string;
  attemptNumber: number;
  requestedModel: string;
  priceSnapshot: PriceSnapshot | null;
  // PX05: shared per-execution output budget. Every dispatch clamps its output
  // cap through this so the SUM of stage maxima cannot exceed the reservation.
  outputBudget?: ExecutionOutputBudget;
  // Execution-wide usage promise accumulator to track all dispatched streaming calls
  usagePromises?: Promise<unknown>[];
  isFinalized?: () => boolean;
}

export type MeteredCallFactory = (
  stage: string,
  participant: string,
  requestedModel: string,
  priceSnapshot?: PriceSnapshot | null,
) => MeteredCallContext | null;

interface ComputedCosts {
  inputCost: number;
  outputCost: number;
  thinkingCost: number;
  totalCost: number;
}

// ============================================================================
// NORMALIZATION
// ============================================================================

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function finiteRate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * Computes costs only from a server-supplied price snapshot. Returns null when
 * the price is unknown, which forces the call to stay `pending` rather than
 * settling at a fabricated $0.
 */
function computeCosts(
  snapshot: PriceSnapshot | null | undefined,
  usage: NormalizedUsage,
): ComputedCosts | null {
  if (!snapshot) return null;
  const inputRate = finiteRate(snapshot.inputRatePer1M);
  const outputRate = finiteRate(snapshot.outputRatePer1M);
  const thinkingRate = snapshot.thinkingRatePer1M === undefined
    ? outputRate
    : finiteRate(snapshot.thinkingRatePer1M);
  if (inputRate === null || outputRate === null || thinkingRate === null) return null;

  const cacheReadRate = finiteRate(snapshot.cachedReadRatePer1M === undefined ? inputRate : snapshot.cachedReadRatePer1M);
  const cacheWriteRate = finiteRate(snapshot.cachedWriteRatePer1M === undefined ? inputRate : snapshot.cachedWriteRatePer1M);
  const fee = finiteRate(snapshot.requestUsd === undefined ? 0 : snapshot.requestUsd);
  if (cacheReadRate === null || cacheWriteRate === null || fee === null) return null;
  const cachedRead = usage.cachedReadTokens ?? 0;
  const cachedWrite = usage.cachedWriteTokens ?? 0;
  const uncached = usage.inputTokens - cachedRead - cachedWrite;
  const inputCost = round6((uncached * inputRate + cachedRead * cacheReadRate + cachedWrite * cacheWriteRate) / TOKENS_PER_MILLION + fee);
  const outputCost = round6((usage.outputTokens / TOKENS_PER_MILLION) * outputRate);
  const thinkingCost = round6((usage.thinkingTokens / TOKENS_PER_MILLION) * thinkingRate);
  const totalCost = round6(inputCost + outputCost + thinkingCost);
  if (!Number.isFinite(totalCost)) return null;
  return { inputCost, outputCost, thinkingCost, totalCost };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function safeEnqueue(
  store: ExecutionStoreClient,
  executionId: string | null,
  kind: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await enqueueReconciliation(store, { executionId, kind, payload });
  } catch (error) {
    // Never swallow silently: an unpersisted reconciliation job is itself an
    // accounting defect that must be visible.
    console.error('[PX03] reconciliation enqueue failed:', {
      kind,
      executionId,
      error: errorMessage(error),
    });
  }
}

async function safeRecord(
  store: ExecutionStoreClient,
  record: RecordModelCallInput,
): Promise<void> {
  try {
    await recordModelCall(store, record);
  } catch {
    // Best-effort: the pre-dispatch row (if any) remains pending.
  }
}

// ============================================================================
// METERED CALL
// ============================================================================

/**
 * Records a model call before dispatch, invokes `dispatch`, then updates that
 * same row with served model / normalized usage / cost_status.
 *
 * Fail-closed: if the pre-dispatch row cannot be written, the provider call is
 * NOT dispatched and a MeteredCallAccountingError is thrown. Post-dispatch
 * accounting failures leave a `pending` row + durable reconciliation job and
 * never block the caller's answer stream.
 */
export async function runMeteredCall<T>(
  input: RunMeteredCallInput,
  dispatch: () => Promise<MeteredDispatchResult<T>>,
): Promise<T> {
  const terminalStatuses = new Set(['completed', 'cancelled', 'failed', 'indeterminate']);
  if (
    (input.execution?.status && terminalStatuses.has(input.execution.status)) ||
    (input.isFinalized && input.isFinalized())
  ) {
    throw new MeteredCallAccountingError(
      input.execution.id,
      'execution_already_finalized',
      `Cannot dispatch metered call for finalized execution (${input.execution?.status ?? 'finalized'})`,
    );
  }

  const attemptNumber = input.attemptNumber ?? 1;
  const base: RecordModelCallInput = {
    execution_id: input.execution.id,
    stage: input.stage,
    participant: input.participant,
    attempt_number: attemptNumber,
    requested_model: input.requestedModel ?? null,
    resolved_model: input.resolvedModel ?? null,
    status: 'dispatched',
    cost_status: 'pending',
    price_snapshot: input.priceSnapshot ?? null,
  };

  // 1) Durable pre-dispatch row. FAIL CLOSED: if we cannot record the call, we
  //    do NOT dispatch it. An unaccountable provider call is exactly what this
  //    ledger exists to prevent, so the request fails with a reconciliation job
  //    instead of silently making an untracked call.
  try {
    await recordModelCall(input.store, base);
  } catch (error) {
    console.error('[PX03] model_call pre-dispatch write failed; refusing to dispatch:', {
      executionId: input.execution.id,
      stage: input.stage,
      participant: input.participant,
      attemptNumber,
      error: errorMessage(error),
    });
    await safeEnqueue(input.store, input.execution.id, 'model_call_pre_dispatch_failed', {
      stage: input.stage,
      participant: input.participant,
      attemptNumber,
      error: errorMessage(error),
    });
    throw new MeteredCallAccountingError(
      input.execution.id,
      'model_call_pre_dispatch_failed',
      errorMessage(error),
    );
  }

  // 2) Dispatch. A provider failure rethrows (the caller maps it to a 502) and
  //    leaves the row pending, never settled.
  let outcome: MeteredDispatchResult<T>;
  try {
    outcome = await dispatch();
  } catch (error) {
    if (error instanceof MeteredDispatchNotSentError) {
      // The dispatch function rejected before touching the upstream. Account
      // for zero usage even if an earlier stage of this execution was billed.
      await safeRecord(input.store, {
        ...base, status: 'not_dispatched', cost_status: 'settled', total_cost: 0,
        input_tokens: 0, output_tokens: 0, thinking_tokens: 0,
        input_cost: 0, output_cost: 0, thinking_cost: 0,
      });
      throw error.dispatchError;
    }
    await safeRecord(input.store, { ...base, status: 'failed' });
    await safeEnqueue(input.store, input.execution.id, 'model_call_unsettled', {
      stage: input.stage, participant: input.participant, attemptNumber, reason: 'dispatch_error',
    });
    throw error;
  }

  // Streaming callers settle from the teed usage stream after the body is
  // consumed; leave the pre-dispatch row pending until then.
  if (input.deferSettlement && outcome.status !== 'failed') {
    return outcome.result;
  }

  // 3) Normalize usage and settle only when both usage and a server price are
  //    known. Anything else stays pending with a durable reconciliation job.
  const usage = input.deferSettlement ? null : normalizeUsage(outcome.usage);
  const modelMatches = matchesTariff(input.priceSnapshot, outcome.servedModel);
  const costs = usage && modelMatches ? computeCosts(input.priceSnapshot, usage) : null;

  if (usage && costs) {
    try {
      await recordModelCall(input.store, {
        ...base,
        served_model: outcome.servedModel ?? null,
        upstream_request_id: outcome.upstreamRequestId ?? null,
        status: outcome.status ?? 'completed',
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        thinking_tokens: usage.thinkingTokens,
        input_cost: costs.inputCost,
        output_cost: costs.outputCost,
        thinking_cost: costs.thinkingCost,
        total_cost: costs.totalCost,
        cost_status: 'settled' satisfies CostStatus,
      });
    } catch (error) {
      // The row remains pending: a failed settlement is never a settled receipt.
      await safeEnqueue(input.store, input.execution.id, 'model_call_settlement_failed', {
        stage: input.stage,
        participant: input.participant,
        attemptNumber,
        error: errorMessage(error),
      });
    }
  } else {
    await safeRecord(input.store, {
      ...base,
      served_model: outcome.servedModel ?? null,
      upstream_request_id: outcome.upstreamRequestId ?? null,
      status: outcome.status ?? 'completed',
      cost_status: 'pending',
    });
    await safeEnqueue(input.store, input.execution.id, 'model_call_unsettled', {
      stage: input.stage,
      participant: input.participant,
      attemptNumber,
      upstreamRequestId: outcome.upstreamRequestId ?? null,
      usageProvided: usage !== null,
      priceProvided: Boolean(input.priceSnapshot),
      ...(!modelMatches ? { reason: 'served_model_mismatch' } : {}),
    });
  }

  return outcome.result;
}

/**
 * Settles a previously pre-recorded metered call from provider-reported usage
 * (used by the streaming path after the response body has been consumed). Only
 * a provider-reported usage AND a server price snapshot produce a `settled`
 * receipt; anything else leaves the existing row `pending` (never $0.00).
 * Best-effort: a write failure leaves the row pending for reconciliation.
 */
export async function settleMeteredCallFromUsage(
  input: RunMeteredCallInput,
  usage: NormalizedUsage | null | undefined,
  resolvedModel?: string | null,
  upstreamRequestId: string | null = null,
): Promise<void> {
  const normalized = normalizeUsage(usage);
  const modelMatches = matchesTariff(input.priceSnapshot, resolvedModel);
  const costs = normalized && modelMatches ? computeCosts(input.priceSnapshot, normalized) : null;
  const attemptNumber = input.attemptNumber ?? 1;
  const identity = { stage: input.stage, participant: input.participant, attemptNumber, upstreamRequestId };
  const base: RecordModelCallInput = {
    execution_id: input.execution.id,
    stage: input.stage,
    participant: input.participant,
    attempt_number: attemptNumber,
    requested_model: input.requestedModel ?? null,
    resolved_model: input.resolvedModel ?? resolvedModel ?? null,
    served_model: resolvedModel ?? input.resolvedModel ?? null,
    upstream_request_id: upstreamRequestId,
    price_snapshot: input.priceSnapshot ?? null,
  };
  if (!normalized || !costs) {
    // Only the owner of a pre-recorded stream can update a pending row.
    if (input.deferSettlement) {
      await safeRecord(input.store, {
        ...base, status: 'usage_unsettled', cost_status: 'pending',
        input_tokens: normalized?.inputTokens, output_tokens: normalized?.outputTokens,
        thinking_tokens: normalized?.thinkingTokens,
      });
      await safeEnqueue(input.store, input.execution.id, 'model_call_unsettled', {
        ...identity, usageProvided: normalized !== null, priceProvided: Boolean(input.priceSnapshot),
        ...(!modelMatches ? { reason: 'served_model_mismatch' } : {}),
      });
    }
    return;
  }
  try {
    await recordModelCall(input.store, {
      ...base,
      status: 'completed',
      input_tokens: normalized.inputTokens,
      output_tokens: normalized.outputTokens,
      thinking_tokens: normalized.thinkingTokens,
      input_cost: costs.inputCost,
      output_cost: costs.outputCost,
      thinking_cost: costs.thinkingCost,
      total_cost: costs.totalCost,
      cost_status: 'settled',
    });
  } catch {
    await safeEnqueue(input.store, input.execution.id, 'model_call_settlement_failed', identity);
  }
}
