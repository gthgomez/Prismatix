// src/services/conversationExport.ts
// F10: Conversation export and portability (JSON and formatted Markdown).
// Exports provenance, model receipts, and attachment references with filename sanitization.
// Strictly excludes credentials and secrets.

import type { Message } from '../types';
import { extractTextContent } from '../utils';
import { formatUsd } from '../utils/costFormat';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  listConversations,
  loadConversation,
  type ConversationSummary,
  type LoadedMessage,
} from './conversationService';

export interface ExportableConversation {
  id: string;
  title: string;
  createdAt?: string;
  lastActivityAt?: string;
  projectId?: string | null;
  projectName?: string | null;
  messages: ExportableMessage[];
}

export interface ExportableMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt?: string;
  model?: string;
  provider?: string;
  cost?: number;
  costStatus?: string;
  estimatedUsd?: number;
  totalTokens?: number;
  comparisonSlot?: 'A' | 'B';
  responseStatus?: string;
  promptTokens?: number;
  completionTokens?: number;
  attachments?: Array<{
    name: string;
    kind?: string;
    size?: number;
    pageCount?: number;
    sheetCount?: number;
  }>;
}

/**
 * Sanitizes a title string into a safe file name across Windows, Mac, and Linux.
 */
export function sanitizeFilename(title: string, extension: 'json' | 'md'): string {
  const safe = (title || 'conversation')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .trim()
    .slice(0, 60);

  const date = new Date().toISOString().slice(0, 10);
  return `${safe || 'conversation'}_${date}.${extension}`;
}

function money(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

// Preserve legacy amounts without asserting a status. Estimates must never
// occupy the field imported by older clients as an actual historical cost.
function exportReceipt(message: Pick<ExportableMessage, 'cost' | 'estimatedUsd' | 'costStatus'>) {
  const { costStatus } = message;
  const amount = money(message.cost);
  if (costStatus === 'estimated' || costStatus === 'pending') {
    return { estimatedUsd: money(message.estimatedUsd) ?? amount, costStatus };
  }
  if (costStatus && costStatus !== 'settled') return { costStatus };
  return { cost: amount, costStatus: amount === undefined && costStatus === 'settled' ? 'unknown' : costStatus };
}

/** A comparison banner is a UI grouping. Export its actual responses in
 * order, each with its own model and receipt. No execution or request IDs. */
export function exportDisplayedMessages(messages: readonly Message[]): ExportableMessage[] {
  return messages.flatMap<ExportableMessage>(message => {
    const pair = message.comparisonResults;
    if (pair && message.role === 'assistant') {
      return [pair.modelA, pair.modelB].map((child, index) => ({
        id: child.assistantMessageId,
        createdAt: message.createdAt,
        role: 'assistant' as const,
        model: child.model,
        comparisonSlot: index === 0 ? 'A' as const : 'B' as const,
        responseStatus: child.status,
        content: child.hasResponse === false ? '' : child.content,
        ...exportReceipt(child),
      }));
    }
    const price = message.cost;
    const status = price?.status ?? (price?.finalUsd !== undefined ? 'settled'
      : price?.estimatedUsd !== undefined ? 'estimated' : undefined);
    return [{
      id: message.id,
      createdAt: message.createdAt,
      role: message.role,
      content: extractTextContent(message.content),
      model: message.reportedModel ?? message.model,
      provider: message.provider,
      ...exportReceipt({ cost: status === 'settled' ? price?.finalUsd : undefined,
        estimatedUsd: price?.estimatedUsd, costStatus: status }),
      promptTokens: price?.breakdownSource === 'confirmed' ? price.promptTokens : undefined,
      completionTokens: price?.breakdownSource === 'confirmed' ? price.completionTokens : undefined,
      attachments: message.attachments?.map(a => ({
        name: a.name,
        kind: a.kind,
        size: a.size ?? a.sizeBytes,
        pageCount: a.pageCount,
        sheetCount: a.sheetCount,
      })),
    }];
  });
}

function portableConversation(conversation: ExportableConversation) {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    lastActivityAt: conversation.lastActivityAt,
    project: conversation.projectName || conversation.projectId
      ? { id: conversation.projectId, name: conversation.projectName }
      : null,
    messages: conversation.messages.map(m => ({
      id: m.id,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt,
      model: m.model,
      provider: m.provider,
      comparisonSlot: m.comparisonSlot,
      responseStatus: m.responseStatus,
      ...exportReceipt(m),
      tokens: m.promptTokens !== undefined || m.completionTokens !== undefined || m.totalTokens !== undefined
        ? { promptTokens: m.promptTokens, completionTokens: m.completionTokens, totalTokens: m.totalTokens }
        : undefined,
      attachments: m.attachments?.map(({ name, kind, size, pageCount, sheetCount }) =>
        ({ name, kind, size, pageCount, sheetCount })),
    })),
  };
}

export function formatConversationJson(conversation: ExportableConversation): string {
  return JSON.stringify({
    exportVersion: '1.0',
    exportedAt: new Date().toISOString(),
    conversation: portableConversation(conversation),
  }, null, 2);
}

export function formatBulkExportJson(conversations: ExportableConversation[]): string {
  return JSON.stringify({
    exportVersion: '1.0',
    exportedAt: new Date().toISOString(),
    totalConversations: conversations.length,
    conversations: conversations.map(portableConversation),
  }, null, 2);
}

/**
 * Formats a single conversation as human-readable GitHub Flavored Markdown.
 */
export function formatConversationMarkdown(conversation: ExportableConversation): string {
  const lines: string[] = [];

  lines.push(`# ${conversation.title || 'Untitled Conversation'}`);
  lines.push('');
  lines.push(`- **Conversation ID**: \`${conversation.id}\``);
  if (conversation.createdAt) lines.push(`- **Created**: ${conversation.createdAt}`);
  if (conversation.projectName) lines.push(`- **Project Workspace**: ${conversation.projectName}`);
  lines.push(`- **Exported**: ${new Date().toISOString()}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of conversation.messages) {
    const isUser = msg.role === 'user';
    const roleHeading = isUser ? '### User' : `### Assistant (${msg.model || 'Auto-routed'})`;

    lines.push(roleHeading);
    if (msg.comparisonSlot) {
      lines.push(`*Comparison ${msg.comparisonSlot}${msg.responseStatus ? ' · ' + msg.responseStatus : ''}*`);
    }
    if (msg.createdAt) {
      lines.push(`*Sent: ${msg.createdAt}*`);
    }

    if (msg.attachments && msg.attachments.length > 0) {
      lines.push('');
      lines.push('**Attachments:**');
      for (const att of msg.attachments) {
        const details: string[] = [];
        if (att.size) details.push(`${Math.round(att.size / 1024)} KB`);
        if (att.pageCount) details.push(`${att.pageCount} pages`);
        if (att.sheetCount) details.push(`${att.sheetCount} sheets`);
        const detailStr = details.length > 0 ? ` (${details.join(', ')})` : '';
        lines.push(`- 📎 \`${att.name}\`${detailStr}`);
      }
    }

    lines.push('');
    lines.push(msg.content || (msg.comparisonSlot ? '*No answer was recorded.*' : ''));
    lines.push('');

    if (!isUser && (msg.cost !== undefined || msg.estimatedUsd !== undefined || msg.costStatus)) {
      const receipt = exportReceipt(msg);
      const estimate = 'estimatedUsd' in receipt ? receipt.estimatedUsd : undefined;
      const costAmount = estimate !== undefined ? `Estimate ${formatUsd(estimate)}`
        : 'cost' in receipt && receipt.cost !== undefined ? formatUsd(receipt.cost) : 'Amount unavailable';
      const status = receipt.costStatus ? ` [${receipt.costStatus}]` : '';
      lines.push(`> *Receipt: ${costAmount}${status}*`);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Initiates browser file download for exported content.
 */
export function downloadFile(content: string, filename: string, mimeType: string): void {
  if (typeof window === 'undefined') return;

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface ExportProgress {
  stage: 'listing' | 'messages' | 'complete' | 'cancelled';
  conversationsLoaded: number;
  totalConversations?: number;
  currentTitle?: string;
}

export interface ExportResult {
  conversations: ExportableConversation[];
  partialErrors: Array<{ conversationId: string; error: string }>;
  isComplete: boolean;
}

/**
 * Paginates through the user's complete conversation and message history.
 * Never silences errors, preserves full model/cost/receipt metadata, and supports cancellation (F10).
 */
export async function fetchAllExportableConversations(
  client: SupabaseClient,
  options: {
    onProgress?: (progress: ExportProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ExportResult> {
  const allSummaries: ConversationSummary[] = [];
  const seen = new Set<string>();
  let beforeCursor: { lastActivityAt: string; id: string } | undefined = undefined;
  const PAGE_LIMIT = 50;

  // 1. Fetch entire conversation list without arbitrary 100-item cap
  while (true) {
    if (options.signal?.aborted) {
      return { conversations: [], partialErrors: [], isComplete: false };
    }

    const batch = await listConversations(client, {
      limit: PAGE_LIMIT,
      before: beforeCursor,
    });

    if (batch.length === 0) break;
    for (const row of batch) {
      if (seen.has(row.id)) throw new Error('Conversation listing changed during export. Please retry.');
      seen.add(row.id);
      allSummaries.push(row);
    }

    if (options.onProgress) {
      options.onProgress({
        stage: 'listing',
        conversationsLoaded: allSummaries.length,
      });
    }

    if (batch.length < PAGE_LIMIT) break;
    const last = batch[batch.length - 1];
    if (!last) break;
    beforeCursor = { lastActivityAt: last.lastActivityAt, id: last.id };
  }

  const exportableList: ExportableConversation[] = [];
  const partialErrors: Array<{ conversationId: string; error: string }> = [];

  // 2. Fetch all messages per conversation
  for (let i = 0; i < allSummaries.length; i++) {
    if (options.signal?.aborted) {
      return { conversations: exportableList, partialErrors, isComplete: false };
    }

    const summary = allSummaries[i];
    if (!summary) continue;

    if (options.onProgress) {
      options.onProgress({
        stage: 'messages',
        conversationsLoaded: i + 1,
        totalConversations: allSummaries.length,
        currentTitle: summary.title || 'Untitled',
      });
    }

    try {
      const allMessages: LoadedMessage[] = [];
      const seenMessages = new Set<string>();
      let msgBeforeCursor: { createdAt: string; id: string } | undefined = undefined;
      const MSG_PAGE_LIMIT = 100;

      while (true) {
        if (options.signal?.aborted) return { conversations: exportableList, partialErrors, isComplete: false };

        const msgBatch = await loadConversation(client, summary.id, {
          limit: MSG_PAGE_LIMIT,
          before: msgBeforeCursor,
        });

        if (options.signal?.aborted) return { conversations: exportableList, partialErrors, isComplete: false };
        if (msgBatch.length === 0) break;
        for (const row of msgBatch) {
          if (seenMessages.has(row.id)) throw new Error('Message listing changed during export. Please retry.');
          seenMessages.add(row.id);
        }
        allMessages.unshift(...msgBatch);

        if (msgBatch.length < MSG_PAGE_LIMIT) break;
        const oldest = msgBatch[0];
        if (!oldest) break;
        msgBeforeCursor = { createdAt: oldest.createdAt, id: oldest.id };
      }

      exportableList.push({
        id: summary.id,
        title: summary.title || 'Untitled Conversation',
        lastActivityAt: summary.lastActivityAt,
        projectId: summary.projectId,
        messages: allMessages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          createdAt: m.createdAt,
          model: m.provenance?.reportedModel ?? m.provenance?.model,
          provider: m.provenance?.provider,
          cost: m.provenance?.cost?.totalUsd,
          costStatus: m.provenance?.cost?.costStatus,
          totalTokens: m.tokenCount ?? undefined,
          attachments: m.attachments?.map((a) => ({
            name: a.name || 'attachment',
            kind: a.kind,
            size: a.size || undefined,
          })),
        })),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      partialErrors.push({ conversationId: summary.id, error: errMsg });
    }
  }

  if (options.onProgress) {
    options.onProgress({
      stage: 'complete',
      conversationsLoaded: exportableList.length,
      totalConversations: allSummaries.length,
    });
  }

  return {
    conversations: exportableList,
    partialErrors,
    isComplete: !partialErrors.length && !options.signal?.aborted,
  };
}
