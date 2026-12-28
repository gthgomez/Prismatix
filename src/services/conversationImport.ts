// src/services/conversationImport.ts
// F16: Conversation import and migration for Prismatix JSON format.
// Validates schema, previews content, maps projects, avoids duplicates,
// labels historical costs as 'imported' (never billable), and enforces user isolation.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExportableConversation, ExportableMessage } from './conversationExport';

export interface ImportPreview {
  valid: boolean;
  version?: string;
  totalConversations: number;
  totalMessages: number;
  conversations: Array<{
    id: string;
    title: string;
    messageCount: number;
    createdAt?: string;
    projectName?: string | null;
  }>;
  projects: Array<{ id?: string; name: string }>;
  warnings: string[];
  error?: string;
}

export interface ImportOptions {
  skipExisting?: boolean;
  assignProjectId?: string | null;
  accountId?: string;
  signal?: AbortSignal;
}

export interface ImportResult {
  success: boolean;
  importedConversations: number;
  importedMessages: number;
  skippedConversations: number;
  errors: string[];
}

function isUuid(val: string): boolean {
  return typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Normalizes input JSON from Prismatix, ChatGPT, or Claude into standard exportable format.
 */
export function normalizeImportConversations(
  parsed: unknown,
): { version: string; conversations: ExportableConversation[] } | null {
  if (!parsed || typeof parsed !== 'object') return null;

  let version = '1.0';
  let conversationsList: ExportableConversation[] = [];

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { version, conversations: [] };
    const first = parsed[0] as Record<string, unknown>;

    // 1. Claude export: array of objects with chat_messages
    if (first && typeof first === 'object' && 'chat_messages' in first) {
      if (parsed.some(c => !c || !Array.isArray(c.chat_messages))) return null;
      conversationsList = (parsed as any[]).map((c, i) => ({
        id: typeof c.uuid === 'string' && isUuid(c.uuid) ? c.uuid : generateUuid(),
        title: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : `Claude Conversation ${i + 1}`,
        createdAt: typeof c.created_at === 'string' ? c.created_at : new Date().toISOString(),
        messages: Array.isArray(c.chat_messages)
          ? c.chat_messages
              .filter((m: any) => m && (m.sender === 'human' || m.sender === 'assistant'))
              .map((m: any) => ({
                role: m.sender === 'human' ? 'user' : 'assistant',
                content: typeof m.text === 'string' ? m.text : '',
              }))
              .filter((m: any) => m.content.length > 0)
          : [],
      }));
      return { version: 'claude-v1', conversations: conversationsList };
    }

    // 2. ChatGPT export: array of objects with mapping or create_time
    if (first && typeof first === 'object' && ('mapping' in first || ('title' in first && 'create_time' in first))) {
      if (parsed.some(c => !c || typeof c.mapping !== 'object' || !c.mapping)) return null;
      conversationsList = (parsed as any[]).map((c, i) => {
        const msgs: ExportableMessage[] = [];
        if (c.mapping && typeof c.mapping === 'object') {
          for (const node of Object.values(c.mapping) as any[]) {
            const m = node?.message;
            if (m && m.content && Array.isArray(m.content.parts)) {
              const text = m.content.parts.filter((p: any) => typeof p === 'string').join('\n').trim();
              const role = m.author?.role === 'user' ? 'user' : m.author?.role === 'assistant' ? 'assistant' : null;
              if (role && text) {
                msgs.push({ role, content: text });
              }
            }
          }
        }
        return {
          id: typeof c.id === 'string' && isUuid(c.id) ? c.id : generateUuid(),
          title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : `ChatGPT Conversation ${i + 1}`,
          createdAt: typeof c.create_time === 'number' && Number.isFinite(new Date(c.create_time * 1000).getTime())
            ? new Date(c.create_time * 1000).toISOString() : undefined,
          messages: msgs,
        };
      });
      return { version: 'chatgpt-v1', conversations: conversationsList };
    }

    conversationsList = parsed as ExportableConversation[];
  } else {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.exportVersion === 'string') version = obj.exportVersion;
    else if (typeof obj.version === 'string') version = obj.version;
    if (Array.isArray(obj.conversations)) {
      conversationsList = obj.conversations as ExportableConversation[];
    } else if (obj.conversation && typeof obj.conversation === 'object') {
      conversationsList = [obj.conversation as ExportableConversation];
    } else if (typeof obj.id === 'string' && Array.isArray(obj.messages)) {
      conversationsList = [obj as unknown as ExportableConversation];
    } else {
      return null;
    }
  }

  // Native downloads nest projects and token counts. Accept older flat
  // archives too. Never use arbitrary imported fields as a database row.
  for (const conv of conversationsList) {
    if (!conv || typeof conv !== 'object') continue;
    const project = (conv as { project?: { id?: unknown; name?: unknown } }).project;
    if (typeof project?.id === 'string') conv.projectId = project.id;
    if (typeof project?.name === 'string') conv.projectName = project.name;
    if (!Array.isArray(conv.messages)) continue;
    for (const message of conv.messages) {
      if (!message || typeof message !== 'object') continue;
      const tokens = (message as { tokens?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } }).tokens;
      if (tokens) {
        message.promptTokens = tokens.promptTokens;
        message.completionTokens = tokens.completionTokens;
        message.totalTokens = tokens.totalTokens;
      }
    }
  }
  return { version, conversations: conversationsList };
}

function textMessages(messages: unknown): ExportableMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.filter(m => m && (m.role === 'user' || m.role === 'assistant') &&
    typeof m.content === 'string' && m.content.trim().length > 0);
}

function tokenCount(value?: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Validates and previews a Prismatix, ChatGPT, or Claude JSON export without persisting anything.
 */
export function previewConversationImport(rawJson: string): ImportPreview {
  const warnings: string[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      totalConversations: 0,
      totalMessages: 0,
      conversations: [],
      projects: [],
      warnings: [],
      error: `Invalid JSON syntax: ${(err as Error).message}`,
    };
  }

  const normalized = normalizeImportConversations(parsed);
  if (!normalized) {
    return {
      valid: false,
      totalConversations: 0,
      totalMessages: 0,
      conversations: [],
      projects: [],
      warnings: [],
      error: 'JSON structure does not contain valid conversations or messages.',
    };
  }

  const { version, conversations: conversationsList } = normalized;

  const projectsMap = new Map<string, { id?: string; name: string }>();
  const validatedConvs: ImportPreview['conversations'] = [];
  let totalMessages = 0;

  for (let i = 0; i < conversationsList.length; i++) {
    const conv = conversationsList[i];
    if (!conv || typeof conv !== 'object') {
      warnings.push(`Item ${i + 1} is not a valid conversation object; skipped.`);
      continue;
    }

    const title = typeof conv.title === 'string' && conv.title.trim() ? conv.title.trim() : `Imported Conversation ${i + 1}`;
    const rawMessages = Array.isArray(conv.messages) ? conv.messages : [];
    const validMessages = textMessages(rawMessages);
    if (!validMessages.length) {
      warnings.push(`Conversation "${title}" contains no supported text messages and will be skipped.`);
      continue;
    }
    if (validMessages.length !== rawMessages.length)
      warnings.push(`Conversation "${title}" omits ${rawMessages.length - validMessages.length} empty or unsupported messages.`);
    if (validMessages.some(message => message.attachments?.length))
      warnings.push(`Conversation "${title}" includes attachment references. Only message text will be restored.`);

    if (validMessages.length > 1000) {
      warnings.push(`Conversation "${title}" has ${validMessages.length} messages (exceeds the 1,000-message limit). Only the first 1,000 messages will be imported.`);
    }

    const hasLongMessage = validMessages.some((m) => m.content.length > 100000);
    if (hasLongMessage) {
      warnings.push(`Conversation "${title}" contains message(s) exceeding 100,000 characters. Content will be bounded to 100,000 characters with an explicit truncation notice.`);
    }

    totalMessages += Math.min(validMessages.length, 1000);

    if (typeof conv.projectName === 'string' && conv.projectName) {
      projectsMap.set(conv.projectName, { id: conv.projectId || undefined, name: conv.projectName });
    }

    validatedConvs.push({
      id: typeof conv.id === 'string' && isUuid(conv.id) ? conv.id : generateUuid(),
      title,
      messageCount: Math.min(validMessages.length, 1000),
      createdAt: typeof conv.createdAt === 'string' ? conv.createdAt : undefined,
      projectName: typeof conv.projectName === 'string' ? conv.projectName : null,
    });
  }

  return {
    valid: validatedConvs.length > 0,
    error: validatedConvs.length ? undefined : 'No conversations contain supported text messages.',
    version,
    totalConversations: validatedConvs.length,
    totalMessages,
    conversations: validatedConvs,
    projects: Array.from(projectsMap.values()),
    warnings,
  };
}

/**
 * Executes a validated import into the user's Supabase account.
 * Labels historical costs as 'imported' and prevents billing mutations.
 */
export async function executeConversationImport(
  client: SupabaseClient,
  rawJson: string,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const preview = previewConversationImport(rawJson);
  if (!preview.valid) {
    return {
      success: false,
      importedConversations: 0,
      importedMessages: 0,
      skippedConversations: 0,
      errors: [preview.error || 'Invalid import payload'],
    };
  }

  const {
    data: { user },
  } = await client.auth.getUser();

  if (!user || (options.accountId && user.id !== options.accountId)) {
    return {
      success: false,
      importedConversations: 0,
      importedMessages: 0,
      skippedConversations: 0,
      errors: ['User session not authenticated.'],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      success: false,
      importedConversations: 0,
      importedMessages: 0,
      skippedConversations: 0,
      errors: ['JSON parse failed.'],
    };
  }

  const normalized = normalizeImportConversations(parsed);
  const rawList: ExportableConversation[] = normalized?.conversations || [];

  let importedConversations = 0;
  let importedMessages = 0;
  let skippedConversations = 0;
  const errors: string[] = [];

  // The RPC updates an existing owned chat. Check precisely the IDs in
  // the archive in bounded queries, including accounts with >1,000 chats.
  const ids = [...new Set(rawList.filter(conv => conv && isUuid(conv.id)).map(conv => conv.id))];
  const existingIds = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    if (options.signal?.aborted) break;
    const { data, error } = await client.from('conversations').select('id')
      .in('id', ids.slice(offset, offset + 50)).eq('user_id', user.id);
    if (error || !Array.isArray(data)) {
      return { success:false, importedConversations, importedMessages, skippedConversations,
        errors:['Could not check existing conversations. No changes made.'] };
    }
    for (const row of data) existingIds.add(row.id);
  }

  for (const [index,conv] of rawList.entries()) {
    try {
      if (options.signal?.aborted) {
        errors.push('Import stopped. Conversations already imported are still saved.');
        break;
      }
      if (!conv || typeof conv !== 'object') continue;
      const boundedMessages = textMessages(conv.messages).slice(0, 1000);
      if (!boundedMessages.length) continue;
      let targetConvId = conv.id && isUuid(conv.id) ? conv.id : generateUuid();

      if (existingIds.has(targetConvId)) {
        if (options.skipExisting) {
          skippedConversations++;
          continue;
        } else {
          // Re-key conversation ID to avoid colliding with existing records
          targetConvId = generateUuid();
        }
      }

      const convTitle = (typeof conv.title === 'string' && conv.title.trim()) || `Imported Conversation ${index + 1}`;
      const projectId = options.assignProjectId !== undefined ? options.assignProjectId : conv.projectId || null;

      const isReKeyed = targetConvId !== conv.id;
      const messagesPayload = boundedMessages.map((msg) => {
        const isLong = msg.content.length > 100000;
        const boundedContent = isLong
          ? msg.content.slice(0, 99950) + '\n\n[Content truncated at 100,000 characters]'
          : msg.content;

        return {
          id: (!isReKeyed && msg.id && isUuid(msg.id)) ? msg.id : generateUuid(),
          role: msg.role,
          content: boundedContent,
          model: msg.model || null,
          tokenCount: msg.totalTokens !== undefined ? tokenCount(msg.totalTokens) :
            tokenCount(msg.promptTokens) + tokenCount(msg.completionTokens),
          createdAt: msg.createdAt || new Date().toISOString(),
          cost: (!msg.costStatus || msg.costStatus === 'settled') && typeof msg.cost === 'number' &&
            Number.isFinite(msg.cost) && msg.cost >= 0 ? msg.cost : null,
          truncated: isLong || undefined,
        };
      });

      // Auth can change during a bulk operation. Each RPC is atomic for a
      // single chat. Do not submit another after a close or account switch.
      const current = await client.auth.getUser();
      if (current.error || current.data.user?.id !== user.id || options.signal?.aborted) {
        errors.push('Import stopped. Check your account before continuing.');
        break;
      }
      const { data: rpcData, error: rpcErr } = await client.rpc('px16_import_conversation', {
        p_conversation: {
          id: targetConvId,
          title: convTitle,
          projectId: projectId && isUuid(projectId) ? projectId : null,
          createdAt: conv.createdAt || new Date().toISOString(),
          lastActivityAt: conv.lastActivityAt || new Date().toISOString(),
          messages: messagesPayload,
        },
      });

      if (rpcErr) {
        errors.push(`Failed to import conversation "${convTitle}": ${rpcErr.message}`);
        continue;
      }

      const res = rpcData as { success?: boolean; conversation_id?: string; messages_count?: number } | null;
      if (res?.success) {
        importedConversations++;
        const count = typeof res.messages_count === 'number' && Number.isSafeInteger(res.messages_count) &&
          res.messages_count >= 0 ? res.messages_count : undefined;
        importedMessages += count ?? 0;
        if (count !== messagesPayload.length) {
          errors.push(`"${convTitle}" confirmed ${count ?? 'an unknown number'} of ${messagesPayload.length} messages. Check for duplicates before retrying.`);
        }
        existingIds.add(res.conversation_id || targetConvId);
      } else {
        errors.push(`Failed to import conversation "${convTitle}": unexpected server response`);
      }
    } catch (err) {
      errors.push(`Exception importing conversation: ${(err as Error).message}`);
    }
  }

  return {
    success: importedConversations + skippedConversations > 0 && errors.length === 0,
    importedConversations,
    importedMessages,
    skippedConversations,
    errors,
  };
}
