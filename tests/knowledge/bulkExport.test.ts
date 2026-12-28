import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllExportableConversations } from '../../src/services/conversationExport';
import { listConversations, loadConversation } from '../../src/services/conversationService';

vi.mock('../../src/services/conversationService', () => ({
  listConversations: vi.fn(),
  loadConversation: vi.fn(),
}));

const client = {} as SupabaseClient;
const rows = Array.from({ length: 50 }, (_, i) => ({
  id: 'chat-' + i,
  title: 'Notebook ' + i,
  lastActivityAt: new Date(i).toISOString(),
  projectId: null,
}));
const messages = Array.from({ length: 100 }, (_, i) => ({
  id: 'note-' + i,
  role: 'user' as const,
  content: 'Text',
  createdAt: new Date(i).toISOString(),
  attachments: [],
  tokenCount: null,
  executionId: null,
}));
describe('Complete and cancellable multi-page exports', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  it('stops when an earlier batch of conversations is repeated', async () => {
    vi.mocked(listConversations)
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce(rows)
      .mockResolvedValue([]);
    vi.mocked(loadConversation).mockResolvedValue([]);
    await expect(fetchAllExportableConversations(client)).rejects.toThrow(/listing changed/);
    expect(loadConversation).not.toHaveBeenCalled();
  });
  it('does not silently return an archive with a repeated page of messages', async () => {
    vi.mocked(listConversations).mockResolvedValue([rows[0]!]);
    vi.mocked(loadConversation)
      .mockResolvedValueOnce(messages)
      .mockResolvedValueOnce(messages)
      .mockResolvedValue([]);
    const archive = await fetchAllExportableConversations(client);
    expect(archive.isComplete).toBe(false);
    expect(archive.partialErrors).toHaveLength(1);
    expect(archive.conversations).toHaveLength(0);
  });
  it('keeps chronological message order through keyset pagination', async () => {
    vi.mocked(listConversations).mockResolvedValue([rows[0]!]);
    vi.mocked(loadConversation)
      .mockResolvedValueOnce(messages)
      .mockResolvedValueOnce([{ ...messages[0]!, id: 'first', createdAt: new Date(-1).toISOString() }]);
    const archive = await fetchAllExportableConversations(client);
    expect(archive.isComplete).toBe(true);
    expect(archive.conversations[0]!.messages.map((m) => m.id)).toEqual([
      'first',
      ...messages.map((m) => m.id),
    ]);
    expect(loadConversation).toHaveBeenLastCalledWith(client, 'chat-0', {
      limit: 100,
      before: { createdAt: messages[0]!.createdAt, id: messages[0]!.id },
    });
  });
  it('does not add an incomplete conversation when cancelled in flight', async () => {
    const controller = new AbortController();
    vi.mocked(listConversations).mockResolvedValue([rows[0]!]);
    vi.mocked(loadConversation)
      .mockImplementationOnce(async () => {
        controller.abort();
        return messages;
      })
      .mockResolvedValue([]);
    const result = await fetchAllExportableConversations(client, { signal: controller.signal });
    expect(result).toMatchObject({ isComplete: false, conversations: [] });
  });
});
