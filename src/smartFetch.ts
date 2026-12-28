// smartFetch.ts - Frontend API utility for Prismatix router communication
// FIXED: Supports multiple file attachments in a single message

import { withTextAttachments } from './turnQuery';
import { supabase } from './lib/supabase';
import { CONFIG } from './config';
import { devLog, devWarn, devError } from './utils';
import { noteServerTariffVersion } from './catalogSkew';
import { readRouterStream } from './hooks/useStreamHandler';
import { isKnownModel } from './modelCatalog';
import { isProviderId, type ProviderId } from './providerRegistry';
import { retryAfterSeconds as parseRetryAfter } from '../supabase/functions/_shared/retry_after';
import type { StreamTerminationStatus } from './hooks/useStreamHandler';
import type { TerminalReceipt } from '../supabase/functions/_shared/execution_receipt';
import type { AttachmentRef } from '../supabase/functions/_shared/conversation_attachments';
import type {
  DebateParticipant,
  DebateProfile,
  FileUploadPayload,
  GeminiFlashThinkingLevel,
  Message,
  RouteExplanation,
  RouterModel,
  RouterProvider,
} from './types';

const STORAGE_KEY = 'prismatix_conversation_id';
const MAX_ROUTER_QUERY_LENGTH = 50000;
const QUERY_SAFETY_MARGIN = 2000;
const MAX_CLIENT_QUERY_LENGTH = MAX_ROUTER_QUERY_LENGTH - QUERY_SAFETY_MARGIN;

export interface DebateRequestOptions {
  mode?: 'debate' | 'off' | 'auto';
  debateProfile?: DebateProfile;
  routingProfile?: 'balanced' | 'economy' | 'capability';
  spendCapUsd?: number;
  /** PX08: binds the two Compare executions to one server-validated group. */
  comparisonGroupId?: string;
}

export interface DebateResponseMetadata {
  debateActive?: boolean;
  debateProfile?: DebateProfile;
  debateTrigger?: string;
  debateModel?: string;
  debateExecutionMode?: 'auto' | 'manual';
  debateCostNote?: string;
  debateDegraded?: boolean;
  debateDegradedReason?: string;
}

interface RouterRequestPayload {
  query: string;
  originalQuery?: string;
  conversationId: string;
  platform: string;
  history: ReturnType<typeof messagesToHistory>;
  images?: Array<{ data: string | undefined; mediaType: string }>;
  imageData?: string;
  mediaType?: string;
  imageStorageUrl?: string;
  videoAssetIds?: string[];
  attachmentRefs?: AttachmentRef[];
  modelOverride?: string;
  geminiFlashThinkingLevel: GeminiFlashThinkingLevel;
  mode?: 'debate' | 'off' | 'auto';
  debateProfile?: DebateProfile;
  routingProfile?: 'balanced' | 'economy' | 'capability';
  spendCapUsd?: number;
  comparisonGroupId?: string;
  singleCallOnly?: boolean;
}

export interface RouterResponseBase {
  memoryHits?: number;
  /** Absent when the router does not identify the model that served the turn. */
  model?: RouterModel;
  /** Raw nonempty server identifier when it is not in this client's model catalog. */
  reportedModel?: string;
  provider?: RouterProvider;
  complexityScore: number;
  modelId?: string;
  modelOverride?: string;
  geminiFlashThinkingLevel?: GeminiFlashThinkingLevel;
  costEstimateUsd?: number;
  costPricingVersion?: string;
  routeInfo?: RouteExplanation;
  rationale?: string;
  debateActive?: boolean;
  debateProfile?: DebateProfile;
  debateTrigger?: string;
  debateModel?: string;
  debateExecutionMode?: 'auto' | 'manual';
  debateCostNote?: string;
  debateDegraded?: boolean;
  debateDegradedReason?: string;
  debateParticipants?: DebateParticipant[];
  /** PX06: server-issued execution identity (correlates the terminal receipt). */
  executionId?: string;
  /** PX07: stable per-logical-send request id (reused on the 401 retry). */
  clientRequestId?: string;
  receipt?: TerminalReceipt;
  terminationStatus?: StreamTerminationStatus;
  isDoneReceived?: boolean;
  streamError?: unknown;
}

/**
 * PX07: thrown when the router returns 409 `duplicate_request` — the same
 * logical send already created an execution. The caller must load/show the
 * existing turn and NEVER auto-dispatch a new paid request.
 */
export class DuplicateRequestError extends Error {
  readonly code = 'duplicate_request';
  readonly executionId?: string;

  constructor(executionId?: string) {
    super('duplicate_request');
    this.name = 'DuplicateRequestError';
    this.executionId = executionId;
  }
}

/**
 * Typed router error carrying HTTP status, structured code, and optional retry-after.
 */
export class RouterApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly executionId?: string;
  readonly provider?: ProviderId;

  constructor(
    status: number,
    code: string,
    message: string,
    options?: { retryAfterSeconds?: number; executionId?: string; provider?: ProviderId },
  ) {
    super(message);
    this.name = 'RouterApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.executionId = options?.executionId;
    this.provider = options?.provider;
  }
}

/**
 * Parses the router's X-Route-Decision header (URI-encoded compact JSON).
 * Returns undefined when absent or malformed — the route explanation is
 * additive metadata and must never break the stream.
 */
function parseRouteDecisionHeader(header: string | null): RouteExplanation | undefined {
  if (!header) return undefined;
  try {
    const parsed = JSON.parse(decodeURIComponent(header)) as Partial<RouteExplanation>;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.modelTier === 'string' &&
      typeof parsed.reason === 'string' &&
      (parsed.selection === 'auto' || parsed.selection === 'override')
    ) {
      return {
        selection: parsed.selection,
        modelTier: parsed.modelTier as RouterModel,
        gateway: parsed.gateway === 'opencode' ? 'opencode' : 'direct_fallback',
        reason: parsed.reason,
        fallbackUsed: parsed.fallbackUsed === true,
        role: parsed.role,
        attemptedModels: Array.isArray(parsed.attemptedModels)
          ? parsed.attemptedModels.filter((m): m is string => typeof m === 'string')
          : undefined,
        priceKnown: parsed.priceKnown !== false,
      };
    }
  } catch {
    /* malformed header — ignore */
  }
  return undefined;
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return atob(padded);
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  const payloadPart = parts[1];
  if (!payloadPart) return null;
  try {
    const json = base64UrlDecode(payloadPart);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

async function signOutLocal(context: string, expectedUserId?: string, expectedToken?: string): Promise<void> {
  try {
    if (expectedUserId) {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user?.id !== expectedUserId || (expectedToken && session.access_token !== expectedToken)) return;
    }
    devWarn('[smartFetch] Local sign-out:', context);
    await supabase.auth.signOut({ scope: 'local' });
  } catch (err) {
    devWarn('[smartFetch] Local sign-out failed:', err);
  }
}

// Only the router's authentication check is known to precede admission.
// An opaque 401, a provider failure or an execution receipt is not permission
// to resubmit a potentially billable request.
function rejectedBeforeAdmission(response: Response, text: string): boolean {
  if (response.status !== 401 || ['X-Execution-Id', 'X-Prismatix-Execution-Id', 'X-Router-Model']
    .some((header) => response.headers.has(header))) return false;
  try {
    const body = JSON.parse(text);
    return Object.keys(body).length === 1 && body.error === 'Unauthorized: Invalid or expired token';
  } catch {
    return false;
  }
}

/**
 * Generates a valid UUID v4
 */
function generateUUID(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

/**
 * Generates or retrieves conversation ID from localStorage
 */
export function getConversationId(): string {
  let conversationId = localStorage.getItem(STORAGE_KEY);

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (!conversationId || !uuidRegex.test(conversationId)) {
    conversationId = generateUUID();
    localStorage.setItem(STORAGE_KEY, conversationId);
    devLog('[smartFetch] Generated new conversation UUID:', conversationId.slice(0, 8));
  }

  return conversationId;
}

/**
 * PX07: pins the active conversation id when the user switches conversations.
 * Only a well-formed UUID is accepted; anything else is ignored so a malformed
 * client value can never become the router's conversation id.
 */
export function setConversationId(conversationId: string | null | undefined): void {
  if (typeof conversationId !== 'string') return;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(conversationId)) return;
  localStorage.setItem(STORAGE_KEY, conversationId);
  devLog('[smartFetch] Active conversation set:', conversationId.slice(0, 8));
}

/**
 * Resets the conversation by clearing the stored ID
 */
export function resetConversation(): void {
  localStorage.removeItem(STORAGE_KEY);
  devLog('[smartFetch] Conversation reset');
}

/**
 * Converts Message[] to router history format
 */
function messagesToHistory(messages: Message[]) {
  return messages.map(msg => ({
    role: msg.role,
    content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
    ...(msg.imageData && { imageData: msg.imageData }),
    ...(msg.mediaType && { mediaType: msg.mediaType })
  }));
}

/**
 * Retrieve environment variables from Vite
 */
function getEnvVar(key: string): string {
  const value = import.meta.env[key];
  if (!value) {
    throw new Error(`Missing environment variable: ${key}. Check your .env file.`);
  }
  return value;
}

/**
 * Gets the current user's access token from Supabase session
 * Includes automatic token refresh if expired or expiring soon
 */
async function getAccessToken(expectedUserId?: string): Promise<string> {
  const { data: { session }, error } = await supabase.auth.getSession();
  
  if (error) {
    devError('[smartFetch] Session error:', error);
    const lowered = String(error.message || '').toLowerCase();
    if (lowered.includes('invalid refresh token') || lowered.includes('refresh token not found')) {
      await signOutLocal('invalid-refresh-token', expectedUserId);
      throw new Error('Session expired. Please sign in again.');
    }
    throw new Error('Failed to get session: ' + error.message);
  }
  
  if (!session?.access_token) {
    throw new Error('No active session. Please sign in.');
  }
  if (expectedUserId && session.user?.id !== expectedUserId) {
    throw new Error('The signed-in account changed before the request could be sent.');
  }

  const expectedHost = hostOf(CONFIG.SUPABASE_URL);
  const payload = decodeJwtPayload(session.access_token);
  const issuer = typeof payload?.iss === 'string' ? payload.iss : '';
  const issuerHost = issuer ? hostOf(issuer) : '';

  if (expectedHost && issuerHost && expectedHost !== issuerHost) {
    devError('[smartFetch] Token issuer mismatch:', { issuerHost, expectedHost });
    await signOutLocal('token-issuer-mismatch', expectedUserId);
    throw new Error(
      `Session token is for ${issuerHost}, but app is configured for ${expectedHost}. ` +
      'Clear site data and sign in again.'
    );
  }

  return session.access_token;
}

/**
 * Calls the Prismatix router and returns a ReadableStream for streaming responses
 * 
 * ✅ FIX: Now accepts array of attachments and builds proper multimodal content
 * 
 * @param query - The user's message text
 * @param history - Previous messages in the conversation
 * @param attachments - Array of file attachments (images or text files)
 * @param modelOverride - Optional manual model selection (bypasses auto-routing)
 * @param imageStorageUrl - Optional private Supabase storage reference for persisted history
 */
interface RouterRequestScope {
  conversationId: string;
  userId?: string;
  originalQuery?: string;
  attachmentRefs?: AttachmentRef[];
  singleCallOnly?: boolean;
}

export async function askPrismatix(
  query: string,
  history: Message[] = [],
  attachments: FileUploadPayload[] = [],
  modelOverride?: string | null,
  geminiFlashThinkingLevel: GeminiFlashThinkingLevel = 'high',
  debateOptions?: DebateRequestOptions,
  imageStorageUrl?: string,
  signal?: AbortSignal,
  attachmentRefs?: AttachmentRef[],
  routingProfile?: 'balanced' | 'economy' | 'capability',
  spendCapUsd?: number,
  scope?: RouterRequestScope,
): Promise<(RouterResponseBase & { stream: ReadableStream<Uint8Array> }) | null> {
  try {
    if (spendCapUsd !== undefined && (!Number.isFinite(spendCapUsd) || spendCapUsd < 0)) {
      throw new Error('The spend cap must be a non-negative amount. Check your routing preferences.');
    }
    const routerEndpoint = CONFIG.ROUTER_ENDPOINT || getEnvVar('VITE_ROUTER_ENDPOINT');
    if (!routerEndpoint) {
      throw new Error('Missing VITE_ROUTER_ENDPOINT. Check your Vercel env vars.');
    }
    let accessToken = await getAccessToken(scope?.userId);
    const conversationId = scope?.conversationId ?? getConversationId();
    // PX07: ONE stable id per logical send. It is reused on the 401 retry so a
    // retried request cannot create a second execution.
    const clientRequestId = generateUUID();
    
    // ✅ FIX: Build arrays for multiple images and text file content
    const imageAttachments = attachments.filter((f) => f.isImage && f.imageData);
    const videoAttachments = attachments.filter(
      (f) => f.kind === 'video' && f.videoAssetId && f.status === 'ready',
    );
    const finalQuery = withTextAttachments(query, attachments);

    if (finalQuery.length > MAX_CLIENT_QUERY_LENGTH) {
      throw new Error(
        `Request is too large (${finalQuery.length} characters). ` +
        `Please reduce text attachment size and keep total prompt content under ${MAX_CLIENT_QUERY_LENGTH} characters.`
      );
    }

    const payload: RouterRequestPayload = {
      query: finalQuery,
      conversationId,
      platform: 'web',
      history: messagesToHistory(history),
      geminiFlashThinkingLevel,
    };
    if (debateOptions?.comparisonGroupId) {
      payload.comparisonGroupId = debateOptions.comparisonGroupId;
    }
    if (scope?.singleCallOnly) payload.singleCallOnly = true;

    // PX07: keep the user's ORIGINAL query for display/persistence. The model
    // still receives `finalQuery` (with text-file content); the persisted
    // message content is the original so a reload never shows a merged prompt.
    const originalQuery = scope?.originalQuery ?? query;
    if (finalQuery !== originalQuery) {
      payload.originalQuery = originalQuery;
    }

    if (imageAttachments.length > 0) {
      payload.images = imageAttachments.map(img => ({
        data: img.imageData,
        mediaType: img.mediaType || 'image/png'
      }));
      // Legacy single-image fields for backwards compatibility
      payload.imageData = imageAttachments[0]?.imageData;
      payload.mediaType = imageAttachments[0]?.mediaType || 'image/png';
    }

    if (imageStorageUrl) {
      payload.imageStorageUrl = imageStorageUrl;
    }

    if (attachmentRefs && attachmentRefs.length > 0) {
      payload.attachmentRefs = attachmentRefs;
    }

    if (videoAttachments.length > 0) {
      payload.videoAssetIds = videoAttachments
        .map((video) => video.videoAssetId)
        .filter((assetId): assetId is string => typeof assetId === 'string' && assetId.length > 0);
    }

    if (modelOverride) {
      payload.modelOverride = modelOverride;
      devLog('[smartFetch] Manual model override:', modelOverride);
    }

    if (!debateOptions?.comparisonGroupId && debateOptions?.mode === 'debate' && debateOptions.debateProfile) {
      payload.mode = 'debate';
      payload.debateProfile = debateOptions.debateProfile;
    } else if (!debateOptions?.comparisonGroupId && debateOptions?.mode === 'auto') {
      payload.mode = 'auto';
    } else {
      payload.mode = 'off';
      payload.debateProfile = 'off';
    }

    if (routingProfile) {
      payload.routingProfile = routingProfile;
    }

    if (spendCapUsd !== undefined) {
      payload.spendCapUsd = spendCapUsd;
    }

    devLog('[smartFetch] Request:', {
      endpoint: routerEndpoint,
      conversationId: conversationId.slice(0, 8),
      queryLength: finalQuery.length,
      historyLength: history.length,
      imageCount: imageAttachments.length,
      videoCount: videoAttachments.length,
      modelOverride: modelOverride || 'auto',
      geminiFlashThinkingLevel,
      debateMode: payload.mode || 'off',
      debateProfile: payload.debateProfile || 'off',
    });

    const doFetch = (token: string) => fetch(routerEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'x-client-request-id': clientRequestId,
        ...(CONFIG.SUPABASE_ANON_KEY ? { 'apikey': CONFIG.SUPABASE_ANON_KEY } : {})
      },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    }).then(response => {
      // Rejections carry release identity too, including a gateway 401.
      const tariff = response.headers.get('X-Prismatix-Tariff');
      if (tariff) noteServerTariffVersion(tariff);
      return response;
    });

    // PX07: 409 disambiguation. `duplicate_request` is surfaced as a typed error
    // so the client can load the existing turn; `request_key_conflict` and every
    // other error are ordinary failures (never a silent reload).
    const throwRouterError = (status: number, text: string, headers?: Headers): never => {
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new RouterApiError(status, `http_${status}`, `Router returned ${status}`);
      }
      const code = String(parsed?.code ?? parsed?.error ?? `http_${status}`);
      if (status === 409 && code === 'duplicate_request') {
        throw new DuplicateRequestError(
          typeof parsed?.executionId === 'string' ? parsed.executionId : undefined,
        );
      }
      if (parsed?.error === 'video_not_ready') {
        throw new RouterApiError(status, 'video_not_ready', 'One or more videos are still processing. Please wait and try again.');
      }
      let retryAfterSeconds = parseRetryAfter(headers?.get('Retry-After'));
      if (retryAfterSeconds === undefined) {
        if (typeof parsed?.retry_after === 'number' && Number.isFinite(parsed.retry_after)) {
          retryAfterSeconds = parsed.retry_after;
        } else if (typeof parsed?.retryAfterSeconds === 'number' && Number.isFinite(parsed.retryAfterSeconds)) {
          retryAfterSeconds = parsed.retryAfterSeconds;
        }
      }
      const message = typeof parsed?.error === 'string'
        ? parsed.error
        : typeof parsed?.message === 'string'
        ? parsed.message
        : `Router returned ${status}`;
      throw new RouterApiError(status, code, message, {
        retryAfterSeconds,
        provider: typeof parsed?.provider === 'string' && isProviderId(parsed.provider) ? parsed.provider : undefined,
        executionId: typeof parsed?.executionId === 'string' ? parsed.executionId : undefined,
      });
    };

    let response = await doFetch(accessToken);

    if (!response.ok) {
      const errorText = await response.text();
      devError('[smartFetch] Router Error:', response.status);
      
      if (rejectedBeforeAdmission(response, errorText)) {
        if (!scope?.userId) throw new Error('Session expired. Please sign in again.');
        const latest = await getAccessToken(scope.userId);
        if (latest === accessToken) {
          await signOutLocal('router-session-expired', scope.userId, accessToken);
          throw new Error('Session expired. Please sign in again.');
        }
        accessToken = latest;
        response = await doFetch(accessToken);

        if (!response.ok) {
          const retryText = await response.text();
          devError('[smartFetch] Router Error (after retry):', response.status);
          if (rejectedBeforeAdmission(response, retryText)) {
            await signOutLocal('router-401-after-retry', scope.userId, accessToken);
            throw new Error('Session expired. Please sign in again.');
          }
          throwRouterError(response.status, retryText, response.headers);
        }
      } else {
        throwRouterError(response.status, errorText, response.headers);
      }
    }

    // Extract model info from headers
    const modelHeader = response.headers.get('X-Router-Model');
    const modelIdHeader = response.headers.get('X-Router-Model-Id') || '';
    const providerHeader = response.headers.get('X-Provider') as RouterProvider | null;
    const overrideHeader = response.headers.get('X-Model-Override') || '';
    const geminiThinkingHeader = response.headers.get('X-Gemini-Thinking-Level') || '';
    const complexityHeader = response.headers.get('X-Complexity-Score');
    const rationaleHeader = response.headers.get('X-Router-Rationale');
    const costEstimateHeader = response.headers.get('X-Cost-Estimate-USD');
    const costPricingVersion = response.headers.get('X-Cost-Pricing-Version') || undefined;
    const memoryHitsRaw = response.headers.get('X-Memory-Hits');
    const memoryHits = memoryHitsRaw !== null && /^\d+$/.test(memoryHitsRaw) ? Number(memoryHitsRaw) : undefined;
    // PX06: execution identity for the terminal receipt correlation/lookup.
    const executionId = response.headers.get('X-Prismatix-Execution-Id') || undefined;
    const routeDecisionHeader = response.headers.get('X-Route-Decision');
    const routeInfo = parseRouteDecisionHeader(routeDecisionHeader);
    // Use only an identified catalog model. The request selection is not proof
    // of which route actually served the turn, so missing/invalid server
    // identity stays explicitly unknown instead of inheriting a guessed rate.
    const reportedModel = modelHeader?.trim() || undefined;
    const model = reportedModel && isKnownModel(reportedModel) ? reportedModel : undefined;
    const debateModeHeader = response.headers.get('X-Debate-Mode');
    const debateProfileHeader = response.headers.get('X-Debate-Profile');
    const debateTriggerHeader = response.headers.get('X-Debate-Trigger');
    const debateModelHeader = response.headers.get('X-Debate-Model');
    const debateCostNoteHeader = response.headers.get('X-Debate-Cost-Note');
    const debateDegradedHeader = response.headers.get('X-Debate-Degraded');
    const debateDegradedReasonHeader = response.headers.get('X-Debate-Degraded-Reason');
    const debateExecutionModeHeader = response.headers.get('X-Debate-Execution-Mode');
    const complexityScore = complexityHeader ? parseInt(complexityHeader, 10) : 50;
    const parsedCostEstimate = costEstimateHeader ? Number(costEstimateHeader) : Number.NaN;
    const costEstimateUsd = Number.isFinite(parsedCostEstimate) ? parsedCostEstimate : undefined;
    const appliedGeminiThinkingLevel = geminiThinkingHeader === 'low' || geminiThinkingHeader === 'high'
      ? geminiThinkingHeader
      : undefined;
    const normalizedDebateProfile = debateProfileHeader === 'general' ||
      debateProfileHeader === 'code' ||
      debateProfileHeader === 'video_ui'
      ? debateProfileHeader
      : undefined;
    const debateModeValue = debateModeHeader?.toLowerCase();
    const debateMetadata: DebateResponseMetadata = {
      debateActive: debateModeValue === 'debate' || debateModeValue === 'true' ? true : undefined,
      debateProfile: normalizedDebateProfile,
      debateTrigger: debateTriggerHeader || undefined,
      debateModel: debateModelHeader || undefined,
      debateExecutionMode: debateExecutionModeHeader === 'manual' || debateExecutionModeHeader === 'auto'
        ? debateExecutionModeHeader
        : undefined,
      debateCostNote: debateCostNoteHeader || undefined,
      debateDegraded: debateDegradedHeader === 'true' ? true : undefined,
      debateDegradedReason: debateDegradedReasonHeader || undefined,
    };

    devLog('[smartFetch] Response:', {
      model: model ?? reportedModel ?? 'unreported',
      provider: providerHeader || undefined,
      modelId: modelIdHeader,
      override: overrideHeader,
      geminiThinking: appliedGeminiThinkingLevel,
      costEstimateUsd,
      costPricingVersion,
      debateMode: debateModeHeader || undefined,
      debateProfile: debateMetadata.debateProfile,
      debateTrigger: debateMetadata.debateTrigger,
      debateModel: debateMetadata.debateModel,
      debateExecutionMode: debateMetadata.debateExecutionMode,
      debateCostNote: debateMetadata.debateCostNote,
      complexity: complexityScore,
      rationale: rationaleHeader,
      status: response.status
    });

    if (!response.body) {
      throw new Error('Response body is null');
    }

    return {
      stream: response.body,
      model,
      reportedModel,
      provider: providerHeader || undefined,
      complexityScore,
      modelId: modelIdHeader || undefined,
      modelOverride: overrideHeader || undefined,
      geminiFlashThinkingLevel: appliedGeminiThinkingLevel,
      costEstimateUsd,
      costPricingVersion,
      routeInfo,
      rationale: rationaleHeader || undefined,
      debateActive: debateMetadata.debateActive,
      debateProfile: debateMetadata.debateProfile,
      debateTrigger: debateMetadata.debateTrigger,
      debateModel: debateMetadata.debateModel,
      debateExecutionMode: debateMetadata.debateExecutionMode,
      debateCostNote: debateMetadata.debateCostNote,
      debateDegraded: debateMetadata.debateDegraded,
      debateDegradedReason: debateMetadata.debateDegradedReason,
      executionId,
      clientRequestId,
      memoryHits,
    };
  } catch (error) {
    devError('[smartFetch] Request failed', error instanceof RouterApiError ? error.status : undefined);
    throw error;
  }
}

/**
 * Non-streaming version for simple requests
 */
export async function askPrismatixSync(
  query: string,
  history: Message[] = [],
  attachments: FileUploadPayload[] = [],
  modelOverride?: string | null,
  geminiFlashThinkingLevel: GeminiFlashThinkingLevel = 'high',
  debateOptions?: DebateRequestOptions,
  routingProfile?: 'balanced' | 'economy' | 'capability',
  spendCapUsd?: number,
  signal?: AbortSignal,
  scope?: RouterRequestScope,
  onStreamContent?: (content: string) => void,
): Promise<(RouterResponseBase & { content: string }) | null> {
  const result = await askPrismatix(
    query,
    history,
    attachments,
    modelOverride,
    geminiFlashThinkingLevel,
    debateOptions,
    scope?.attachmentRefs?.find(ref => ref.kind === 'image' && ref.available)?.storageRef ?? undefined,
    signal,
    scope?.attachmentRefs,
    routingProfile,
    spendCapUsd,
    scope,
  );
  if (!result) return null;

  try {
    const streamResult = await readRouterStream(
      result.stream,
      result.costEstimateUsd ? 100 : 50,
      {
        onFirstToken: () => {},
        onUsageUpdate: () => {},
        onContentUpdate: (content) => onStreamContent?.(content),
      },
      signal,
    );

    onStreamContent?.(streamResult.assistantContent);

    const { stream: _, ...base } = result;
    return {
      ...base,
      content: streamResult.assistantContent,
      receipt: streamResult.receipt,
      terminationStatus: streamResult.terminationStatus,
      isDoneReceived: streamResult.isDoneReceived,
      streamError: streamResult.error,
    };
  } catch (error) {
    devError('[smartFetch] Stream reading error:', error);
    const { stream: _, ...base } = result;
    return {
      ...base,
      content: '',
      terminationStatus: 'error',
      isDoneReceived: false,
      streamError: error,
    };
  }
}
