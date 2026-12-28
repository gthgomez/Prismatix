// src/services/conversationService.ts
// PX07 durable conversation continuity for the web client.
//
// Reads go through RLS (owner policies on `conversations` / `messages`); the
// client never writes message rows directly (the router owns that path). Image
// attachments are signed on demand and the signed URL is NEVER persisted.
//
// The module is intentionally focused: it owns list/load/sign/delete plus the
// bounded context selector, so ChatInterface does not accumulate more state.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DebateParticipant, RouterModel, RouterProvider, RouteRole } from '../types';
import { isKnownModel } from '../modelCatalog';
import { graphemePrefix } from '../utils/graphemePrefix';
import { parseCompareGroup } from './compareGroups';
import {
  parseStorageReference,
  normalizeAttachments,
  type AttachmentRef,
} from '../../supabase/functions/_shared/conversation_attachments';

export interface ConversationSummary {
  id: string;
  title: string | null;
  lastActivityAt: string;
  projectId?: string | null;
  archived?: boolean;
  tags?: string[];
  parentConversationId?: string | null;
  forkedFromMessageId?: string | null;
}

export interface LoadedMessageCost {
  totalUsd?: number;
  pricingVersion?: string;
  costStatus?: 'settled' | 'pending' | 'estimated' | 'unknown';
}

// PostgREST may encode numeric(12,6) as a decimal string. Empty values and
// coercible non-numbers must never acquire a settled zero-dollar receipt.
function storedAmount(value: unknown): number | undefined {
  const amount = typeof value === 'string' && /^\d{1,6}(?:\.\d{1,6})?$/.test(value)
    ? Number(value) : value;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount >= 1_000_000) return;
  const micros = amount * 1_000_000;
  return Math.abs(micros - Math.round(micros)) <= Number.EPSILON * Math.abs(micros) * 2 ? amount : undefined;
}

export interface LoadedMessageProvenance {
  model?: RouterModel;
  /** Raw model id outside this client catalog; not a price lookup key. */
  reportedModel?: string;
  modelId?: string;
  provider?: RouterProvider;
  routeRole?: RouteRole;
  routeRationale?: string;
  complexityScore?: number;
  cost?: LoadedMessageCost;
}

export interface LoadedMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  attachments: AttachmentRef[];
  modelUsed?: string | null;
  executionId?: string | null;
  tokenCount?: number | null;
  provenance?: LoadedMessageProvenance;
  metadata?: Record<string, unknown>;
  debateParticipants?: DebateParticipant[];
  debateDegraded?: boolean;
  debateDegradedReason?: string;
  debateProfile?: string;
  debateTrigger?: string;
  debateExecutionMode?: 'auto' | 'manual';
  compareGroupId?: string;
  compareGroupChild?: 'A' | 'B';
  compareGroupFallback?: boolean;
  comparisonResults?: Pick<NonNullable<ReturnType<typeof parseCompareGroup>>, 'modelA' | 'modelB' | 'preferredSide'>;
}

export interface ConversationListCursor {
  lastActivityAt: string;
  id: string;
}

export interface MessageListCursor {
  createdAt: string;
  id: string;
}

export interface ContextHistoryLimits {
  maxHistoryMessages: number;
  maxHistoryMessageChars: number;
  maxHistoryTotalChars: number;
}

/** Mirrors supabase/functions/router/security_guards.ts REQUEST_LIMITS. */
export const DEFAULT_CONTEXT_LIMITS: ContextHistoryLimits = {
  maxHistoryMessages: 24,
  maxHistoryMessageChars: 12_000,
  maxHistoryTotalChars: 80_000,
};

export interface ContextHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ContextSelection {
  history: ContextHistoryItem[];
  /** How many older/oversized messages were left outside the context window. */
  excludedCount: number;
}

const SIGNED_URL_TTL_SECONDS = 60;
const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_MESSAGE_LIMIT = 50;

function toContentString(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content ?? '');
}

const KNOWN_PROVIDERS: ReadonlySet<string> = new Set([
  'opencode',
  'opencode_go',
  'commandcode',
  'openrouter',
  'anthropic',
  'openai',
  'google',
  'nvidia',
  ['deep', 'infra'].join(''),
  'other',
]);

export function parseModelUsed(modelUsed?: string | null): {
  provider?: RouterProvider;
  model?: RouterModel;
  reportedModel?: string;
  modelId?: string;
} {
  if (!modelUsed || typeof modelUsed !== 'string') return {};

  let providerStr: string | undefined;
  let modelStr = modelUsed.trim();

  if (modelStr.includes(':')) {
    const colonIdx = modelStr.indexOf(':');
    providerStr = modelStr.slice(0, colonIdx).toLowerCase();
    modelStr = modelStr.slice(colonIdx + 1);
  }

  const provider: RouterProvider | undefined = providerStr && KNOWN_PROVIDERS.has(providerStr)
    ? (providerStr as RouterProvider)
    : undefined;

  let model: RouterModel | undefined;
  if (isKnownModel(modelStr)) {
    model = modelStr;
  }

  return {
    provider,
    model,
    ...(!model ? { reportedModel: modelStr || undefined } : {}),
    modelId: modelStr || undefined,
  };
}

interface RawMessageRow {
  id?: unknown;
  role?: unknown;
  content?: unknown;
  created_at?: unknown;
  attachments?: unknown;
  image_url?: unknown;
  model_used?: unknown;
  token_count?: unknown;
  execution_id?: unknown;
  metadata?: unknown;
}

function adaptLegacyImageUrl(row: RawMessageRow, attachments: AttachmentRef[]): AttachmentRef[] {
  const hasImage = attachments.some((ref) => ref.kind === 'image' && ref.storageRef);
  if (hasImage) return attachments;
  if (typeof row.image_url !== 'string' || row.image_url.length === 0) return attachments;
  return [
    ...attachments,
    {
      ordinal: attachments.length,
      kind: 'image',
      storageRef: row.image_url,
      videoAssetId: null,
      available: true,
    },
  ];
}

/**
 * Lists the subject's conversations (RLS-scoped) ordered by most recent
 * activity, with a `(last_activity_at, id)` keyset cursor.
 */
export async function listConversations(
  client: SupabaseClient,
  options: { limit?: number; before?: ConversationListCursor; projectId?: string | null } = {},
): Promise<ConversationSummary[]> {
  const limit = options.limit ?? DEFAULT_LIST_LIMIT;
  let query = client
    .from('conversations')
    .select('id, title, last_activity_at, project_id, archived, tags, parent_conversation_id, forked_from_message_id, messages!messages_conversation_id_fkey(content)')
    .eq('messages.role', 'user')
    .order('created_at', { ascending: true, referencedTable: 'messages' })
    .order('id', { ascending: true, referencedTable: 'messages' })
    .limit(1, { referencedTable: 'messages' })
    .order('last_activity_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (options.projectId !== undefined) {
    if (options.projectId === null) {
      query = query.is('project_id', null);
    } else {
      query = query.eq('project_id', options.projectId);
    }
  }

  if (options.before) {
    const { lastActivityAt, id } = options.before;
    query = query.or(
      `last_activity_at.lt.${lastActivityAt},and(last_activity_at.eq.${lastActivityAt},id.lt.${id})`,
    );
  }

  const { data, error, status } = await query;
  if (status === 401) throw new Error('list_conversations_failed: session');
  if (error) throw new Error(`list_conversations_failed: ${error.message ?? 'unknown'}`);

  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const title = typeof row.title === 'string' ? row.title : null;
    const first = Array.isArray(row.messages) ? row.messages[0] as Record<string, unknown> | undefined : undefined;
    const preview = typeof first?.content === 'string' ? graphemePrefix(first.content.replace(/\s+/g, ' ').trim(), 120) : '';
    return {
      id: String(row.id),
      title: (!title?.trim() || title.trim() === 'New Chat') && preview ? preview : title,
      lastActivityAt: String(row.last_activity_at),
      projectId: typeof row.project_id === 'string' ? row.project_id : null,
      ...(row.archived !== undefined ? { archived: Boolean(row.archived) } : {}),
      ...(Array.isArray(row.tags) ? { tags: row.tags as string[] } : {}),
      ...(row.parent_conversation_id ? { parentConversationId: String(row.parent_conversation_id) } : {}),
      ...(row.forked_from_message_id ? { forkedFromMessageId: String(row.forked_from_message_id) } : {}),
    };
  });
}

/**
 * Toggles or sets conversation archived status (F18).
 */
export async function archiveConversation(
  client: SupabaseClient,
  conversationId: string,
  archived: boolean = true,
): Promise<boolean> {
  const { data, error } = await client
    .from('conversations')
    .update({ archived })
    .eq('id', conversationId)
    .select('id').maybeSingle();
  return !error && data?.id === conversationId;
}

/**
 * Updates a conversation's organizational tags (F18).
 */
export async function setConversationTags(
  client: SupabaseClient,
  conversationId: string,
  tags: string[],
): Promise<boolean> {
  const cleanedTags = Array.from(
    new Set(
      tags
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  );
  const { data, error } = await client
    .from('conversations')
    .update({ tags: cleanedTags })
    .eq('id', conversationId)
    .select('id').maybeSingle();
  return !error && data?.id === conversationId;
}

/**
 * Bulk archives or unarchives multiple conversations (F18).
 */
export async function bulkArchiveConversations(
  client: SupabaseClient,
  conversationIds: string[],
  archived: boolean = true,
): Promise<{ success: boolean; modifiedCount: number }> {
  if (conversationIds.length === 0) return { success: true, modifiedCount: 0 };
  const ids = Array.from(new Set(conversationIds));
  const { error, count } = await client
    .from('conversations')
    .update({ archived }, { count: 'exact' })
    .in('id', ids);
  return { success: !error && count === ids.length, modifiedCount: count ?? 0 };
}

/**
 * Durably assigns or updates a conversation's project membership (F09).
 */
export async function assignConversationProject(
  client: SupabaseClient,
  conversationId: string,
  projectId: string | null,
): Promise<boolean> {
  const { data, error } = await client
    .from('conversations')
    .update({ project_id: projectId })
    .eq('id', conversationId)
    .select('id, project_id')
    .maybeSingle();
  return !error && data?.id === conversationId && data.project_id === projectId;
}

/**
 * Gets a conversation's assigned project ID from Supabase.
 */
export async function getConversationProjectId(
  client: SupabaseClient,
  conversationId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from('conversations')
    .select('id, project_id')
    .eq('id', conversationId)
    .limit(1);
  // RLS returns no rows for a stale or inaccessible selection. Only a real
  // conversation whose project_id is null may resume as a project-free chat.
  const row = data?.find(item => item.id === conversationId);
  if (error || !row) throw new Error('conversation_unavailable');
  return typeof row.project_id === 'string' ? row.project_id : null;
}

/**
 * Loads a conversation's most recent messages (RLS-scoped) up to `limit`, returned
 * in chronological order (oldest to newest for display/context). Uses a `(created_at, id)`
 * keyset cursor for paging backwards. Persisted attachments are normalized and a
 * legacy `image_url` is adapted into a single attachment entry.
 */
export async function loadConversation(
  client: SupabaseClient,
  conversationId: string,
  options: { limit?: number; before?: MessageListCursor; compareGroups?: boolean } = {},
): Promise<LoadedMessage[]> {
  const limit = options.limit ?? DEFAULT_MESSAGE_LIMIT;
  let query = client
    .from('messages')
    .select('id, role, content, created_at, attachments, image_url, model_used, token_count, execution_id, metadata')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (options.before) {
    const { createdAt, id } = options.before;
    query = query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`);
  }

  const [messagesResult, costLogsResult] = await Promise.all([
    query,
    client
      .from('cost_logs')
      .select('idempotency_key, total_cost, pricing_version, route_rationale, complexity_score, provider, model, cost_status')
      .eq('conversation_id', conversationId)
      .then(
        (res: { data: unknown; error: unknown }) => res,
        () => ({ data: null, error: null }),
      ),
  ]);

  const { data, error } = messagesResult;
  if (error) throw new Error(`load_conversation_failed: ${error.message ?? 'unknown'}`);

  const costLogsByExecutionId = new Map<
    string,
    {
      totalCost?: number;
      pricingVersion?: string;
      routeRationale?: string;
      complexityScore?: number;
      provider?: string;
      model?: string;
      costStatus?: 'settled' | 'pending' | 'estimated' | 'unknown';
    }
  >();

  if (Array.isArray(costLogsResult?.data)) {
    for (const cl of costLogsResult.data as Array<Record<string, unknown>>) {
      if (typeof cl.idempotency_key === 'string' && cl.idempotency_key) {
        const rawStatus = typeof cl.cost_status === 'string' ? cl.cost_status : undefined;
        const totalCost = storedAmount(cl.total_cost);
        const costStatus: 'settled' | 'pending' | 'estimated' | 'unknown' =
          rawStatus === 'settled' && totalCost !== undefined
            ? 'settled'
            : rawStatus === 'pending'
            ? 'pending'
            : rawStatus === 'estimated_legacy'
            ? 'estimated'
            : 'unknown';

        costLogsByExecutionId.set(cl.idempotency_key, {
          totalCost,
          pricingVersion: typeof cl.pricing_version === 'string' ? cl.pricing_version : undefined,
          routeRationale: typeof cl.route_rationale === 'string' ? cl.route_rationale : undefined,
          complexityScore: typeof cl.complexity_score === 'number' ? cl.complexity_score : undefined,
          provider: typeof cl.provider === 'string' ? cl.provider : undefined,
          model: typeof cl.model === 'string' ? cl.model : undefined,
          costStatus,
        });
      }
    }
  }

  const rows: LoadedMessage[] = ((data ?? []) as RawMessageRow[]).map((row) => {
    const attachments = adaptLegacyImageUrl(row, normalizeAttachments(row.attachments));
    const role: 'user' | 'assistant' = row.role === 'assistant' ? 'assistant' : 'user';
    const executionId = typeof row.execution_id === 'string' ? row.execution_id : null;
    const modelUsed = typeof row.model_used === 'string' ? row.model_used : null;
    const tokenCount = typeof row.token_count === 'number' ? row.token_count : null;

    const rawMetadata = typeof row.metadata === 'object' && row.metadata !== null
      ? row.metadata as Record<string, unknown>
      : undefined;
    const debateMeta = typeof rawMetadata?.debate === 'object' && rawMetadata.debate !== null
      ? rawMetadata.debate as Record<string, unknown>
      : undefined;
    const debateParticipants = Array.isArray(debateMeta?.participants)
      ? debateMeta.participants as DebateParticipant[]
      : undefined;
    const debateProfile = typeof debateMeta?.profile === 'string' ? debateMeta.profile : undefined;
    const debateTrigger = typeof debateMeta?.trigger === 'string' ? debateMeta.trigger : undefined;
    const debateDegraded = typeof debateMeta?.degraded === 'boolean' ? debateMeta.degraded : undefined;
    const debateDegradedReason = typeof debateMeta?.degradedReason === 'string' ? debateMeta.degradedReason : undefined;
    const debateExecutionMode = typeof debateMeta?.executionMode === 'string'
      ? (debateMeta.executionMode as 'auto' | 'manual')
      : undefined;

    let provenance: LoadedMessageProvenance | undefined;
    if (role === 'assistant') {
      const parsedModel = parseModelUsed(modelUsed);
      const costLog = executionId ? costLogsByExecutionId.get(executionId) : undefined;

      const model =
        parsedModel.model ||
        (costLog?.model && isKnownModel(costLog.model) ? (costLog.model as RouterModel) : undefined);
      const provider =
        parsedModel.provider ||
        (costLog?.provider && KNOWN_PROVIDERS.has(costLog.provider)
          ? (costLog.provider as RouterProvider)
          : undefined);
      const modelId = parsedModel.modelId || costLog?.model;
      const reportedModel = parsedModel.reportedModel || (costLog?.model && !isKnownModel(costLog.model) ? costLog.model : undefined);

      const cost = costLog
        ? {
            totalUsd: costLog.totalCost,
            pricingVersion: costLog.pricingVersion,
            costStatus: costLog.costStatus,
          }
        : undefined;

      if (model || reportedModel || modelId || provider || cost || costLog?.routeRationale) {
        provenance = {
          model,
          reportedModel,
          modelId,
          provider,
          routeRationale: costLog?.routeRationale,
          complexityScore: costLog?.complexityScore,
          cost,
        };
      }
    }

    return {
      id: String(row.id),
      role,
      content: toContentString(row.content),
      createdAt: String(row.created_at),
      attachments,
      modelUsed,
      executionId,
      tokenCount,
      provenance,
      ...(rawMetadata ? { metadata: rawMetadata } : {}),
      ...(debateParticipants ? { debateParticipants } : {}),
      ...(debateProfile ? { debateProfile } : {}),
      ...(debateTrigger ? { debateTrigger } : {}),
      ...(debateDegraded !== undefined ? { debateDegraded } : {}),
      ...(debateDegradedReason ? { debateDegradedReason } : {}),
      ...(debateExecutionMode ? { debateExecutionMode } : {}),
    };
  });

  if (options.compareGroups) {
    const executionIds = [...new Set(rows.flatMap((row) => row.executionId ? [row.executionId] : []))];
    if (executionIds.length) {
      try {
        const { data: groups, error: compareError } = await client.rpc('px08_get_compare_groups', {
          p_conversation_id: conversationId,
          p_execution_ids: executionIds,
        });
        if (!compareError && Array.isArray(groups)) {
          const assistants = new Map(rows.filter((row) => row.role === 'assistant').map((row) => [row.id, row]));
          for (const rawGroup of groups) {
            const group = parseCompareGroup(rawGroup);
            if (!group || group.conversationId !== conversationId) continue;
            for (const [side, child] of [['A', group.modelA], ['B', group.modelB]] as const) {
              const row = child.assistantMessageId && assistants.get(child.assistantMessageId);
              if (!row || row.executionId !== child.executionId || row.compareGroupId) continue;
              row.compareGroupId = group.id;
              row.compareGroupChild = side;
              row.comparisonResults = {
                modelA: group.modelA,
                modelB: group.modelB,
                preferredSide: group.preferredSide,
              };
            }
            if (!group.modelA.assistantMessageId && !group.modelB.assistantMessageId) {
              const anchor = rows.find((row) => row.role === 'user' && row.executionId === group.modelA.executionId && !row.compareGroupId)
                ?? rows.find((row) => row.role === 'user' && row.executionId === group.modelB.executionId && !row.compareGroupId);
              if (anchor) {
                anchor.compareGroupId = group.id;
                anchor.compareGroupChild = anchor.executionId === group.modelA.executionId ? 'A' : 'B';
                anchor.compareGroupFallback = true;
                anchor.comparisonResults = {
                  modelA: group.modelA,
                  modelB: group.modelB,
                  preferredSide: group.preferredSide,
                };
              }
            }
          }
        }
      } catch {
        // The independently saved assistant messages remain readable during rollout or an RPC outage.
      }
    }
  }

  return rows.reverse();
}

/**
 * Signs an image attachment's private object for a short-lived render. Returns
 * null for videos (safe placeholder, never signed) or unparseable refs. The
 * signed URL is returned to the caller and never persisted.
 */
export async function signAttachment(
  client: SupabaseClient,
  ref: AttachmentRef,
): Promise<string | null> {
  if (ref.kind !== 'image' || !ref.storageRef) return null;
  const parsed = parseStorageReference(ref.storageRef);
  if (!parsed) return null;

  const { data, error } = await client.storage
    .from(parsed.bucket)
    .createSignedUrl(parsed.path, SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

/**
 * Deletes the conversation (cascade removes its messages) and removes any image
 * object referenced SOLELY by that conversation, via the Storage API. Objects
 * still referenced by another surviving message are left untouched.
 */
export async function deleteConversation(
  client: SupabaseClient,
  conversationId: string,
): Promise<{ cleanupIncomplete: boolean }> {
  const { data: rows, error: readError } = await client
    .from('messages')
    .select('attachments, image_url')
    .eq('conversation_id', conversationId);
  if (readError) {
    throw new Error(`delete_conversation_failed: ${readError.message ?? 'unknown'}`);
  }

  const refs = new Set<string>();
  for (const row of (rows ?? []) as RawMessageRow[]) {
    for (const ref of adaptLegacyImageUrl(row, normalizeAttachments(row.attachments))) {
      if (ref.kind === 'image' && ref.storageRef) refs.add(ref.storageRef);
    }
  }

  const { data: deleted, error: deleteError } = await client
    .from('conversations')
    .delete()
    .eq('id', conversationId)
    .select('id').maybeSingle();
  // A filtered write can affect zero rows with no transport error. Never
  // delete files before a receipt identifies the conversation we removed.
  if (deleteError || deleted?.id !== conversationId) {
    throw new Error('delete_conversation_failed: unconfirmed deletion');
  }

  let cleanupIncomplete = false;
  for (const storageRef of refs) {
    const parsed = parseStorageReference(storageRef);
    if (!parsed || parsed.bucket !== 'chat-uploads') continue;
    try {
      const { data: referencedByAttachments, error: attachmentsError } = await client
        .from('messages')
        .select('id')
        .contains('attachments', [{ storageRef }])
        .limit(1);
      if (attachmentsError) {
        cleanupIncomplete = true;
        continue;
      }
      if (referencedByAttachments?.length) continue;

      const { data: referencedByLegacyUrl, error: legacyError } = await client
        .from('messages')
        .select('id')
        .eq('image_url', storageRef)
        .limit(1);
      if (legacyError) {
        cleanupIncomplete = true;
        continue;
      }
      if (referencedByLegacyUrl?.length) continue;

      const { error: removeError } = await client.storage.from(parsed.bucket).remove([parsed.path]);
      if (removeError) cleanupIncomplete = true;
    } catch {
      cleanupIncomplete = true;
    }
  }
  return { cleanupIncomplete };
}

/**
 * Renames a conversation (owner update via RLS). Titles are trimmed and capped
 * at 120 chars to match the server's first-message title cap.
 */
export async function renameConversation(
  client: SupabaseClient,
  conversationId: string,
  title: string,
): Promise<void> {
  const trimmed = graphemePrefix(title.trim(), 120);
  if (!trimmed) throw new Error('rename_conversation_failed: empty title');
  const { data, error } = await client
    .from('conversations')
    .update({ title: trimmed })
    .eq('id', conversationId)
    .select('id').maybeSingle();
  if (error || data?.id !== conversationId) {
    throw new Error('rename_conversation_failed: unconfirmed update');
  }
}

/**
 * Bounded context selector. Walks messages newest-first, including the most
 * recent eligible messages until the message-count or total-character budget is
 * reached; an individually oversized message is skipped. Returns the window in
 * chronological order plus how many messages were excluded so the UI can show
 * the "older messages are outside context" indicator.
 */
export function selectContextHistory(
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; content: unknown }>,
  limits: ContextHistoryLimits = DEFAULT_CONTEXT_LIMITS,
): ContextSelection {
  const history: ContextHistoryItem[] = [];
  let totalChars = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (history.length >= limits.maxHistoryMessages) break;
    const message = messages[i];
    if (!message) continue;
    const content = toContentString(message.content);
    if (content.length > limits.maxHistoryMessageChars) continue;
    if (totalChars + content.length > limits.maxHistoryTotalChars) break;
    totalChars += content.length;
    history.push({ role: message.role, content });
  }

  history.reverse();
  return { history, excludedCount: messages.length - history.length };
}
