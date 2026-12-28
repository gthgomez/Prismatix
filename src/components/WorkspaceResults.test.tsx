import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentComparisonModal } from './DocumentComparisonModal';
import { UrlIngestionModal } from './UrlIngestionModal';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../lib/supabase', () => ({ supabase: { functions: { invoke } } }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const page = (url: string, textContent: string) => ({
  data: { success: true, data: { url, title: 'Synthetic', textContent, charCount: textContent.length, estimatedTokens: 4 } },
  error: null,
});

describe('Inserting workspace results', () => {
  let root: Root;
  const insert = vi.fn();
  const close = vi.fn();
  const first = 'https://example.com/one';
  const second = 'https://example.com/two';
  const reader = (open = true) => act(() => root.render(
    <UrlIngestionModal isOpen={open} onClose={close} onInsertContent={insert} />,
  ));

  function edit(selector: string, text: string) {
    const field = document.querySelector(selector)!;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
    act(() => {
      setter.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function button(name: string) {
    return Array.from(document.querySelectorAll('dialog button')).find(b => b.textContent === name) as HTMLButtonElement | undefined;
  }

  async function fetchContent() {
    await act(async () => button('Fetch Content')!.click());
  }

  beforeEach(() => {
    root = createRoot(document.createElement('div'));
    invoke.mockReset();
    insert.mockReset();
    close.mockReset();
  });

  afterEach(() => act(() => root.unmount()));

  it.each(['#document-A-name', '#document-B-name', '[aria-label="Document A text"]', '[aria-label="Document B text"]'])(
    'requires fresh comparison after editing %s', (selector) => {
      act(() => root.render(<DocumentComparisonModal isOpen onClose={close} onInsertPrompt={insert} />));
      edit('[aria-label="Document A text"]', 'draft document');
      edit('[aria-label="Document B text"]', 'revised document');
      act(() => button('Analyze & Compare')!.click());
      const insertLabel = 'Insert Comparative Prompt into Chat';
      expect(button(insertLabel)).toBeDefined();
      edit(selector, 'current revision');
      expect(button(insertLabel)).toBeUndefined();
      expect(document.body.textContent).not.toContain('Comparison Metrics');
      act(() => button('Analyze & Compare')!.click());
      act(() => button(insertLabel)!.click());
      expect(insert).toHaveBeenCalledWith(expect.stringContaining('current revision'));
    },
  );

  it('discards obsolete page results and errors on edits', async () => {
    invoke.mockResolvedValueOnce(page(first, 'old content')).mockResolvedValueOnce(page(second, 'latest content'));
    reader();
    edit('input', 'unusable');
    await fetchContent();
    expect(document.querySelector('[role=alert]')).toBeTruthy();
    edit('input', first);
    expect(document.querySelector('[role=alert]')).toBeNull();
    await fetchContent();
    expect(button('Insert into Chat')).toBeDefined();
    edit('input', second);
    expect(button('Insert into Chat')).toBeUndefined();
    expect(document.body.textContent).not.toContain('old content');
    await fetchContent();
    act(() => button('Insert into Chat')!.click());
    expect(insert).toHaveBeenCalledWith(expect.stringContaining('latest content'), second, 'Synthetic');
  });

  it('cancels a pending read when closed and isolates late successes after reopening', async () => {
    let finish!: (result: ReturnType<typeof page>) => void;
    invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(page(second, 'latest content'));
    reader();
    edit('input', first);
    await fetchContent();
    expect(button('Cancel')!.disabled).toBe(false);
    reader(false);
    expect(invoke.mock.calls[0]![1].signal.aborted).toBe(true);
    reader();
    edit('input', second);
    await fetchContent();
    await act(async () => finish(page(first, 'old content')));
    act(() => button('Insert into Chat')!.click());
    expect(insert).toHaveBeenCalledWith(expect.stringContaining('latest content'), second, 'Synthetic');
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it.each([{ textContent: '' }, { url: null }, { description: {} }, { title: 23 }])('rejects unusable page data %j', async (override) => {
    const response = page(first, 'valid');
    Object.assign(response.data.data, override);
    invoke.mockResolvedValueOnce(response);
    reader();
    edit('input', first);
    await fetchContent();
    expect(document.querySelector('[role=alert]')).toBeTruthy();
    expect(button('Insert into Chat')).toBeUndefined();
  });
});
