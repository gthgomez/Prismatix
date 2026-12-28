// usage.ts - PX05 best-effort provider usage extraction.
//
// The router must settle priced calls from what the provider ACTUALLY reports.
// This module is a small, dependency-injected seam that:
//   * observes provider SSE/structured payloads and accumulates the reported
//     usage (Anthropic message_start/message_delta, Google usageMetadata,
//     OpenAI-compatible `usage`), and
//   * consumes a teed SSE branch to return the final usage without blocking the
//     client stream.
//
// It NEVER invents usage: when a provider reports nothing, `usage()` returns
// null and the caller keeps the call pending (the execution-level bounded
// estimate handles that case separately). Deno-free and unit-testable.

import type { Provider } from './router_logic.ts';
import type { InferenceProtocol } from '../_shared/serving_routes.ts';
import { createSseParser, isDoneData } from '../_shared/sse_parser.ts';

export interface NormalizedUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

export interface UsageTracker {
  observe(payload: unknown): void;
  usage(): NormalizedUsage | null;
  servedModel?(): string | undefined;
  hasIdentityConflict?(): boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Validate the final billable buckets again at the ledger boundary. */
export function normalizeUsage(value: NormalizedUsage | null | undefined): NormalizedUsage | null {
  if (!value) return null;
  const { inputTokens, outputTokens, thinkingTokens, cachedReadTokens = 0, cachedWriteTokens = 0 } = value;
  if (!count(inputTokens) || !count(outputTokens) || !count(thinkingTokens) ||
      !count(cachedReadTokens) || !count(cachedWriteTokens) ||
      cachedReadTokens + cachedWriteTokens > inputTokens ||
      !count(inputTokens + outputTokens + thinkingTokens)) return null;
  return {
    inputTokens, outputTokens, thinkingTokens,
    ...(value.cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(value.cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
  };
}

// Missing optional detail means the provider did not split out that category.
// An invalid supplied count makes the price unreliable.
function report(
  input: unknown, output: unknown, thinking: unknown = 0,
  read?: unknown, write?: unknown, total?: unknown,
): NormalizedUsage | null {
  if (!count(input) || !count(output) || !count(thinking) ||
      (read !== undefined && !count(read)) || (write !== undefined && !count(write)) ||
      (total !== undefined && total !== input + output + thinking)) return null;
  return normalizeUsage({
    inputTokens: input, outputTokens: output, thinkingTokens: thinking,
    ...(read !== undefined ? { cachedReadTokens: read } : {}),
    ...(write !== undefined ? { cachedWriteTokens: write } : {}),
  });
}

function chatUsage(raw: unknown, responses: boolean): NormalizedUsage | null {
  const usage = asRecord(raw);
  if (!usage) return null;
  const input = responses ? usage.input_tokens : usage.prompt_tokens;
  const completion = responses ? usage.output_tokens : usage.completion_tokens;
  const readDetails = responses ? usage.input_tokens_details : usage.prompt_tokens_details;
  const outputDetails = responses ? usage.output_tokens_details : usage.completion_tokens_details;
  if ((readDetails !== undefined && !asRecord(readDetails)) ||
      (outputDetails !== undefined && !asRecord(outputDetails))) return null;
  const read = asRecord(readDetails)?.cached_tokens;
  const reasoning = asRecord(outputDetails)?.reasoning_tokens;
  const thinking = reasoning === undefined ? 0 : reasoning;
  if (!count(completion) || !count(thinking) || thinking > completion) return null;
  // Reasoning is part of the reported completion, not an extra charge.
  return report(input, completion - thinking, thinking, read, undefined, usage.total_tokens);
}

function messagesUsage(start: Record<string, unknown> | null, delta: unknown): NormalizedUsage | null {
  const usage = asRecord(delta);
  if (!usage) return null;
  const input = usage.input_tokens === undefined ? start?.input_tokens : usage.input_tokens;
  const read = usage.cache_read_input_tokens === undefined
    ? start?.cache_read_input_tokens : usage.cache_read_input_tokens;
  const write = usage.cache_creation_input_tokens === undefined
    ? start?.cache_creation_input_tokens : usage.cache_creation_input_tokens;
  if (!count(input) || (read !== undefined && !count(read)) || (write !== undefined && !count(write))) return null;
  // Messages reports cache activity separately from its uncached input.
  return report(input + (read ?? 0) + (write ?? 0), usage.output_tokens, 0, read, write);
}

/** A new cumulative report replaces the previous one. Never combine fields
 * from incomplete frames, except for the documented two-stage Messages flow. */
export function createUsageTracker(provider: Provider, protocol?: InferenceProtocol): UsageTracker {
  let latest: NormalizedUsage | null = null;
  let start: Record<string, unknown> | null = null;
  let servedModel: string | undefined;
  let identityConflict = false;

  const observe = (payload: unknown): void => {
    const data = asRecord(payload);
    if (!data) return;
    for (const model of [data.model, data.modelVersion, asRecord(data.response)?.model, asRecord(data.message)?.model]) {
      if (model == null) continue;
      if (typeof model !== 'string' || !/^[A-Za-z0-9._:/-]{1,250}$/.test(model)
        || (servedModel !== undefined && model !== servedModel)) {
        identityConflict = true;
      } else {
        servedModel = model;
      }
    }

    const infer = !protocol && provider === 'opencode';
    if (protocol === 'anthropic_messages' || (!protocol && provider === 'anthropic') ||
        (infer && (data.type === 'message_start' || data.type === 'message_delta'))) {
      if (data.type === 'message_start') {
        // The initial output count is provisional even if it is explicitly zero.
        start = asRecord(asRecord(data.message)?.usage);
        latest = null;
      } else if (data.type === 'message_delta') {
        latest = messagesUsage(start, data.usage);
      }
      return;
    }

    if (protocol === 'google_generate_content' || (!protocol && provider === 'google') ||
        (infer && 'usageMetadata' in data)) {
      if ('usageMetadata' in data) {
        const usage = asRecord(data.usageMetadata);
        latest = report(usage?.promptTokenCount, usage?.candidatesTokenCount, usage?.thoughtsTokenCount,
          usage?.cachedContentTokenCount, undefined, usage?.totalTokenCount);
      }
      return;
    }

    const terminal = data.type === 'response.completed' || data.type === 'response.incomplete';
    if (protocol === 'responses' || (infer && terminal)) {
      if (terminal) latest = chatUsage(asRecord(data.response)?.usage, true);
      return;
    }

    if ('usage' in data) latest = chatUsage(data.usage, false);
  };

  return {
    observe,
    usage: () => identityConflict ? null : latest,
    servedModel: () => servedModel,
    hasIdentityConflict: () => identityConflict,
  };
}

/**
 * Consumes a teed SSE branch, feeding every data frame to the tracker, and
 * resolves with the accumulated usage once the stream ends (or errors). Never
 * throws. A failed stream leaves the charge pending for reconciliation.
 *
 * Parsing is delegated to the shared SSE authority (`createSseParser`) so the
 * router and the browser client agree on framing (CRLF/CR/LF, multi-line data,
 * comments). A malformed record can hide a later correction to the totals.
 */
export async function consumeStreamUsage(
  body: ReadableStream<Uint8Array>,
  tracker: UsageTracker,
): Promise<NormalizedUsage | null> {
  const reader = body.getReader();
  const parser = createSseParser();
  let malformed = false;
  const observeEvents = (events: ReturnType<typeof parser.push>): void => {
    for (const event of events) {
      if (event.comment || isDoneData(event)) continue;
      if (!event.data) continue;
      try {
        tracker.observe(JSON.parse(event.data));
      } catch {
        malformed = true;
      }
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      observeEvents(parser.push(value));
    }
    observeEvents(parser.flush());
  } catch {
    // A broken transport may have lost the last cumulative report.
    return null;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return malformed ? null : tracker.usage();
}

/**
 * Extracts usage from a non-streaming Google `generateContent` response body
 * (SMD skeptic/synth stages). Returns null when no usage is reported.
 */
export function extractGoogleStructuredUsage(responseText: string): NormalizedUsage | null {
  return googleStructuredEvidence(responseText).usage;
}

export function googleStructuredEvidence(responseText: string) {
  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch {
    return { usage: null, servedModel: undefined };
  }
  const tracker = createUsageTracker('google');
  tracker.observe(payload);
  return { usage: tracker.usage(), servedModel: tracker.servedModel?.() };
}
