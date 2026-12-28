import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { executeConversationImport, previewConversationImport } from '../../src/services/conversationImport';
import { formatBulkExportJson, formatConversationJson } from '../../src/services/conversationExport';

const one = {
  id: '47c5c748-31ed-448a-9895-7b1efd2968fa',
  title: 'Autumn',
  projectId: '8b70be3c-6313-43c5-8bb3-57439f650efd',
  projectName: 'Sketches',
  messages: [
    { role: 'assistant' as const, content: 'A red leaf', promptTokens: 11, completionTokens: 4, cost: 0 },
  ],
};
const two = { ...one, id: 'e155ece2-1d41-4811-b73a-98434c43b859', title: 'Spring' };
function service(existing: { id: string }[] | null = []) {
  const getUser = vi.fn(async () => ({ data: { user: { id: 'original' } } }));
  const rpc = vi.fn(async (_name: string, { p_conversation: value }: { p_conversation: typeof one }) => ({
    data: { success: true, conversation_id: value.id, messages_count: value.messages.length },
    error: null,
  }));
  const eq = vi.fn(async () => ({ data: existing, error: existing ? null : { message: 'could not list' } }));
  const client = {
    auth: { getUser },
    rpc,
    from: () => ({ select: () => ({ in: () => ({ eq }) }) }),
  } as unknown as SupabaseClient;
  return { client, rpc, getUser };
}

describe('Conversation portability', () => {
  it('round trips a stored total without inventing prompt usage or importing an estimated amount as charged', async () => {
    const conversation = { ...one, messages: [
      { role: 'assistant' as const, content: 'Example', totalTokens: 80, costStatus: 'pending', cost: 0.15 },
    ] };
    const raw = formatBulkExportJson([conversation]);
    const [saved] = JSON.parse(raw).conversations[0].messages;
    expect(saved.tokens).toEqual({ totalTokens: 80 });
    expect(saved.estimatedUsd).toBe(0.15);
    expect(saved).not.toHaveProperty('cost');
    const { client, rpc } = service();
    await executeConversationImport(client, raw);
    expect(rpc.mock.calls[0]?.[1].p_conversation.messages[0]).toMatchObject({ tokenCount: 80, cost: null });
  });

  it.each([formatConversationJson(one), formatBulkExportJson([one])])(
    'imports the native project, token count and zero cost from a downloaded archive',
    async (raw) => {
      const { client, rpc } = service();
      const preview = previewConversationImport(raw);
      expect(preview.projects).toEqual([{ name: 'Sketches', id: one.projectId }]);
      await executeConversationImport(client, raw);
      expect(rpc.mock.calls[0]![1].p_conversation).toMatchObject({
        projectId: one.projectId,
        messages: [{ tokenCount: 15, cost: 0 }],
      });
    },
  );

  it('uses the preview rules for execution and never rewrites an unsupported role as the user', async () => {
    const { client, rpc } = service();
    const raw = JSON.stringify([
      {
        ...one,
        messages: [
          ...one.messages,
          { role: 'system', content: 'Excluded' },
          { role: 'user', content: '  ' },
          null,
        ],
      },
    ]);
    const preview = previewConversationImport(raw);
    expect(preview.totalMessages).toBe(1);
    expect(preview.warnings.join(' ')).toContain('3');
    const saved = await executeConversationImport(client, raw);
    expect(saved.importedMessages).toBe(1);
    expect(rpc.mock.calls[0]![1].p_conversation.messages).toEqual([
      expect.objectContaining({ content: 'A red leaf' }),
    ]);
  });

  it('does not permit invalid or empty exports or crash on malformed external values', () => {
    for (const input of [
      [null],
      [42],
      [{}],
      { conversations: [{ title: 'missing messages' }] },
      [{ mapping: {}, create_time: 1e50 }],
      { conversation: { messages: [null] } },
    ]) {
      expect(previewConversationImport(JSON.stringify(input)).valid).toBe(false);
    }
  });

  it('does not write if the existing-conversation check is unavailable', async () => {
    const { client, rpc } = service(null);
    const result = await executeConversationImport(client, formatConversationJson(one), {
      skipExisting: true,
    });
    expect(result.success).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('reports a mismatch if the server did not persist all the previewed messages', async () => {
    const { client, rpc } = service();
    rpc.mockResolvedValueOnce({
      data: { success: true, conversation_id: one.id, messages_count: 0 },
      error: null,
    });
    const result = await executeConversationImport(client, formatConversationJson(one));
    expect(result).toMatchObject({ success: false, importedMessages: 0, importedConversations: 1 });
    expect(result.errors.join(' ')).toMatch(/0 of 1/);
  });

  it('stops before the next conversation on account change', async () => {
    const { client, rpc, getUser } = service();
    rpc.mockImplementationOnce(async () => {
      getUser.mockResolvedValue({ data: { user: { id: 'changed' } } });
      return { data: { success: true, conversation_id: one.id, messages_count: 1 }, error: null };
    });
    const result = await executeConversationImport(client, formatBulkExportJson([one, two]), {
      accountId: 'original',
    });
    expect(result).toMatchObject({ success: false, importedConversations: 1 });
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('stops after the current atomic conversation on cancellation', async () => {
    const { client, rpc } = service();
    const controller = new AbortController();
    rpc.mockImplementationOnce(async () => {
      controller.abort();
      return { data: { success: true, conversation_id: one.id, messages_count: 1 }, error: null };
    });
    const result = await executeConversationImport(client, formatBulkExportJson([one, two]), {
      signal: controller.signal,
    });
    expect(result).toMatchObject({ success: false, importedConversations: 1 });
    expect(rpc).toHaveBeenCalledOnce();
  });
});

it('checks only the imported IDs for the current account, with stable duplicate handling', async () => {
  const { client, rpc } = service([{ id: one.id }]);
  const result = await executeConversationImport(client, formatBulkExportJson([one, two, two]), {
    skipExisting: true,
  });
  expect(result).toMatchObject({ success: true, importedConversations: 1, skippedConversations: 2 });
  expect(rpc).toHaveBeenCalledOnce();
  expect(rpc.mock.calls[0]![1].p_conversation.id).toBe(two.id);
});

it('keeps zero counts and project IDs even when the project title is unavailable', () => {
  const chat = {
    ...one,
    projectName: undefined,
    messages: [{ ...one.messages[0]!, promptTokens: 0, completionTokens: 0 }],
  };
  for (const item of [
    JSON.parse(formatConversationJson(chat)).conversation,
    JSON.parse(formatBulkExportJson([chat])).conversations[0],
  ]) {
    expect(item.project.id).toBe(one.projectId);
    expect(item.messages[0].tokens).toEqual({ promptTokens: 0, completionTokens: 0 });
  }
});

it('does not overwrite a duplicate when importing as a copy', async () => {
  const { client, rpc } = service([{ id: one.id }]);
  const messageId = 'e3fdb627-74cd-438c-b675-6707a96d8ec4';
  const result = await executeConversationImport(
    client,
    formatConversationJson({ ...one, messages: [{ ...one.messages[0]!, id: messageId }] }),
    { skipExisting: false },
  );
  expect(result.success).toBe(true);
  const saved = rpc.mock.calls[0]![1].p_conversation;
  expect(saved.id).not.toEqual(one.id);
  expect(saved.messages[0]).toMatchObject({ id: expect.any(String) });
  expect(saved.messages[0]).not.toMatchObject({ id: messageId });
});
