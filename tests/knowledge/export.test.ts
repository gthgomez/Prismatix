// tests/knowledge/export.test.ts
import { describe, it, expect } from 'vitest';
import {
  exportDisplayedMessages,
  formatConversationJson,
  formatConversationMarkdown,
  formatBulkExportJson,
  sanitizeFilename,
  type ExportableConversation,
} from '../../src/services/conversationExport';

describe('Conversation Export Service (F10)', () => {
  const sampleConversation: ExportableConversation = {
    id: 'c123',
    title: 'Financial Analysis: Q4/2026',
    createdAt: '2026-11-07T10:00:00Z',
    lastActivityAt: '2026-11-07T10:05:00Z',
    projectId: 'p456',
    projectName: 'Tax Workspace',
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: 'Please summarize our 2026 operating expenses.',
        createdAt: '2026-11-07T10:00:00Z',
        attachments: [
          {
            name: 'expenses.xlsx',
            size: 20480,
            sheetCount: 2,
          },
        ],
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Total expenses were $145,200 across engineering and operations.',
        createdAt: '2026-11-07T10:00:05Z',
        model: 'gpt-6-sol',
        provider: 'openai',
        cost: 0.0012,
        costStatus: 'settled',
        promptTokens: 250,
        completionTokens: 80,
      },
    ],
  };

  it('sanitizes filename across filesystems', () => {
    const filename = sanitizeFilename('Report: Q4/2026? *Special* <Final>', 'md');
    expect(filename).not.toMatch(/[<>:"/\\|?*]/);
    expect(filename).toMatch(/Report_Q4_2026_Special_Final_\d{4}-\d{2}-\d{2}\.md/);
  });

  it('exports conversation to structured JSON with model provenance and cost receipt', () => {
    const jsonStr = formatConversationJson(sampleConversation);
    const parsed = JSON.parse(jsonStr);

    expect(parsed.exportVersion).toBe('1.0');
    expect(parsed.conversation.id).toBe('c123');
    expect(parsed.conversation.title).toBe('Financial Analysis: Q4/2026');
    expect(parsed.conversation.project.name).toBe('Tax Workspace');
    expect(parsed.conversation.messages).toHaveLength(2);
    expect(parsed.conversation.messages[1].model).toBe('gpt-6-sol');
    expect(parsed.conversation.messages[1].cost).toBe(0.0012);
    expect(parsed.conversation.messages[1].costStatus).toBe('settled');
    expect(parsed.conversation.messages[0].attachments[0].sheetCount).toBe(2);
  });

  it('exports conversation to formatted Markdown with provenance and receipt headers', () => {
    const md = formatConversationMarkdown(sampleConversation);

    expect(md).toContain('# Financial Analysis: Q4/2026');
    expect(md).toContain('- **Project Workspace**: Tax Workspace');
    expect(md).toContain('### User');
    expect(md).toContain('📎 `expenses.xlsx` (20 KB, 2 sheets)');
    expect(md).toContain('### Assistant (gpt-6-sol)');
    expect(md).toContain('> *Receipt: $0.0012 [settled]*');
  });

  it('formats bulk archive export JSON', () => {
    const bulkJson = formatBulkExportJson([sampleConversation]);
    const parsed = JSON.parse(bulkJson);

    expect(parsed.totalConversations).toBe(1);
    expect(parsed.conversations[0].id).toBe('c123');
  });

  it('exports each comparison side separately without fabricating an answer or a settled amount', () => {
    const messages = exportDisplayedMessages([{
      role: 'assistant', timestamp: 10, content: 'Banner', comparisonResults: {
        modelA: { model: 'alpha', content: 'First answer', cost: 0, costStatus: 'settled',
          status: 'completed', executionId: 'internal-key' },
        modelB: { model: 'beta', content: 'Internal diagnostic', hasResponse: false,
          status: 'failed', cost: 0.003, costStatus: 'pending' },
      },
    }]);
    const conversation = { ...sampleConversation, messages };
    const raw = formatConversationJson(conversation);
    const parsed = JSON.parse(raw).conversation.messages;
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ comparisonSlot: 'A', model: 'alpha', content: 'First answer', cost: 0 });
    expect(parsed[1]).toMatchObject({
      comparisonSlot: 'B', model: 'beta', content: '', responseStatus: 'failed', estimatedUsd: 0.003, costStatus: 'pending',
    });
    expect(parsed[1]).not.toHaveProperty('cost');
    expect(JSON.parse(formatBulkExportJson([conversation])).conversations[0].messages).toEqual(parsed);
    const text = formatConversationMarkdown(conversation);
    expect(text).toContain('Estimate $0.0030 [pending]');
    expect(text).toContain('No answer was recorded.');
    expect(text + raw).not.toMatch(/internal-key|Internal diagnostic|Banner/);
  });

  it('only emits supported text and file metadata, and does not fill missing final totals from estimates', () => {
    const messages = exportDisplayedMessages([
      { role: 'user', timestamp: 1, content: [{ text: 'Question' }, { image_url: 'private-url' }] },
      { role: 'assistant', timestamp: 2, content: 'Answer', cost: {
        status: 'settled', estimatedUsd: 0.02, promptTokens: 3, breakdownSource: 'estimated',
      } },
      { role: 'assistant', timestamp: 3, content: 'Tiny', cost: { status: 'settled', finalUsd: 0.0000000001 } },
    ]);
    const metadata = { name: 'notes.txt', kind: 'file', storageRef: 'private-ref', data: 'private-data' };
    messages[0]!.attachments = [metadata];
    const conversation = { ...sampleConversation, messages };
    const json = formatConversationJson(conversation);
    const parsed = JSON.parse(json).conversation.messages;
    expect(parsed[0].content).toBe('Question');
    expect(parsed[0].attachments).toEqual([{ name: 'notes.txt', kind: 'file' }]);
    expect(parsed[1].costStatus).toBe('unknown');
    expect(parsed[1]).not.toHaveProperty('cost');
    expect(parsed[1]).not.toHaveProperty('tokens');
    expect(json).not.toContain('private-');
    expect(formatConversationMarkdown(conversation)).toContain('<$0.000001 [settled]');
  });
});
