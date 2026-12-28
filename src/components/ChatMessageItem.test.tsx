// src/components/ChatMessageItem.test.tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatMessageItem } from './ChatMessageItem';
import type { Message } from '../types';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container.remove();
  root = null;
  vi.restoreAllMocks();
});

function render(ui: React.ReactNode): Root {
  const r = createRoot(container);
  act(() => {
    r.render(ui);
  });
  return r;
}

describe('ChatMessageItem', () => {
  const sampleAssistantMessage: Message = {
    role: 'assistant',
    content: 'Here is an answer',
    timestamp: 1700000000000,
    model: 'gemini-3.8-flash',
    provider: 'google',
  };

  it('identifies an unreviewed first draft without claiming a replacement request or free work', () => {
    const message: Message = {
      ...sampleAssistantMessage, debateDegraded: true, debateDegradedReason: 'debate_draft_only',
      debateParticipants: [{role:'proposer',model:'gemini-3.8-flash',response:'Here is an answer'}],
    };
    root = render(<ChatMessageItem message={message} index={0} isStreaming={false}
      isWaitingFirstToken={false} defaultModelColor='#4ECDC4'
      isMetadataExpanded={true} onToggleMetadata={vi.fn()} />);
    const notice = container.querySelector('.debate-degraded-banner[role=status]');
    expect(notice?.textContent).toMatch(/unreviewed first draft/i);
    expect(notice?.textContent).toMatch(/may still be charged/i);
    expect(container.textContent).not.toMatch(/debate_draft_only|standard response/);
    expect(container.textContent?.split('Here is an answer')).toHaveLength(2);
  });

  it('labels a local image placeholder as a free preview, not a model result', () => {
    const message: Message = {
      role: 'assistant', content: 'Preview placeholder', timestamp: 1700000000000,
      metadata: { imageGeneration: {
        imageUrl: 'data:image/svg+xml;utf8,%3Csvg%3E%3C%2Fsvg%3E',
        prompt: 'A mountain', modelId: 'flux-1-schnell', costUsd: 0, isMock: true,
      } },
    };
    root = render(<ChatMessageItem message={message} index={0} isStreaming={false}
      isWaitingFirstToken={false} defaultModelColor='#4ECDC4'
      isMetadataExpanded={false} onToggleMetadata={vi.fn()} />);
    const card = container.querySelector('.generated-image-card');
    expect(card?.textContent).toContain('Preview placeholder');
    expect(card?.textContent).not.toContain('flux-1-schnell');
    expect(card?.querySelector('img')?.getAttribute('alt')).toBe('Preview placeholder for: A mountain');
    expect(card?.querySelector('a')?.getAttribute('download')).toBe('prismatix-preview.svg');
  });

  it('does not infer a preview from SVG when the result explicitly says it is live', () => {
    const message: Message = {
      role: 'assistant', content: 'Image', timestamp: 1700000000000,
      metadata: { imageGeneration: {
        imageUrl: 'data:image/svg+xml;utf8,%3Csvg%3E%3C%2Fsvg%3E',
        prompt: 'A mountain', modelId: 'example-model', costUsd: 0.04, isMock: false,
      } },
    };
    root = render(<ChatMessageItem message={message} index={0} isStreaming={false}
      isWaitingFirstToken={false} defaultModelColor='#4ECDC4'
      isMetadataExpanded={false} onToggleMetadata={vi.fn()} />);
    expect(container.querySelector('.generated-image-card')?.textContent).toContain('example-model');
    expect(container.querySelector('.generated-image-card')?.textContent).not.toContain('Preview placeholder');
  });

  it('renders assistant message with model pill and invokes onToggleMetadata with index', () => {
    const onToggleMetadata = vi.fn();
    root = render(
      <ChatMessageItem
        message={sampleAssistantMessage}
        index={2}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={onToggleMetadata}
      />,
    );

    const pill = container.querySelector<HTMLButtonElement>('.message-model-pill');
    expect(pill).not.toBeNull();
    act(() => {
      pill?.click();
    });
    expect(onToggleMetadata).toHaveBeenCalledWith(2);
  });

  it('renders expanded metadata popover when isMetadataExpanded is true', () => {
    root = render(
      <ChatMessageItem
        message={sampleAssistantMessage}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={true}
        onToggleMetadata={vi.fn()}
      />,
    );

    const popover = container.querySelector('.metadata-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('google');
  });

  it('renders placeholder when image attachment signature fails', () => {
    const messageWithBrokenImage: Message = {
      role: 'user',
      content: 'Look at this',
      timestamp: 1700000000000,
      attachments: [
        { name: 'photo.png', kind: 'image', isImage: true },
      ],
    };

    root = render(
      <ChatMessageItem
        message={messageWithBrokenImage}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
      />,
    );

    expect(container.querySelector('.message-image-placeholder')?.textContent).toContain('image unavailable');
  });

  it('renders MessageActionToolbar on assistant message and invokes onRegenerate and onFeedback', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onRegenerate = vi.fn();
    const onFeedback = vi.fn();

    root = render(
      <ChatMessageItem
        message={sampleAssistantMessage}
        index={1}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
        onRegenerate={onRegenerate}
        onFeedback={onFeedback}
      />,
    );

    const toolbar = container.querySelector('.message-action-toolbar');
    expect(toolbar).not.toBeNull();

    const regenBtn = container.querySelector<HTMLButtonElement>('.message-regenerate-btn');
    expect(regenBtn).not.toBeNull();
    act(() => {
      regenBtn?.click();
    });
    expect(onRegenerate).toHaveBeenCalledWith(1, undefined);

    const feedbackBtns = container.querySelectorAll<HTMLButtonElement>('.feedback-btn');
    expect(feedbackBtns.length).toBe(2);
    act(() => {
      feedbackBtns[0]?.click();
    });
    expect(onFeedback).toHaveBeenCalledWith(1, 'up');
  });

  it('allows user to enter inline edit mode, modify prompt, and submit', () => {
    const onEditPrompt = vi.fn();
    const userMessage: Message = {
      role: 'user',
      content: 'Original user question',
      timestamp: 1700000000000,
    };

    root = render(
      <ChatMessageItem
        message={userMessage}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
        onEditPrompt={onEditPrompt}
      />,
    );

    // Click Edit button in toolbar
    const editBtn = container.querySelector<HTMLButtonElement>('.message-edit-btn');
    expect(editBtn).not.toBeNull();
    act(() => {
      editBtn?.click();
    });

    // Check textarea is displayed
    const textarea = container.querySelector<HTMLTextAreaElement>('.message-inline-edit-textarea');
    expect(textarea).not.toBeNull();
    expect(textarea?.value).toBe('Original user question');

    // Change text
    act(() => {
      if (textarea) {
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        nativeSetter?.call(textarea, 'Updated question with more details');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    // Click Save & Submit
    const saveBtn = container.querySelector<HTMLButtonElement>('.message-inline-edit-save');
    expect(saveBtn).not.toBeNull();
    act(() => {
      saveBtn?.click();
    });

    expect(onEditPrompt).toHaveBeenCalledWith(0, 'Updated question with more details');
    // After submit, inline edit mode exits
    expect(container.querySelector('.message-inline-edit-textarea')).toBeNull();
  });

  it('cancels inline edit mode on Cancel click without calling onEditPrompt', () => {
    const onEditPrompt = vi.fn();
    const userMessage: Message = {
      role: 'user',
      content: 'Another prompt',
      timestamp: 1700000000000,
    };

    root = render(
      <ChatMessageItem
        message={userMessage}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
        onEditPrompt={onEditPrompt}
      />,
    );

    const editBtn = container.querySelector<HTMLButtonElement>('.message-edit-btn');
    act(() => {
      editBtn?.click();
    });

    const cancelBtn = container.querySelector<HTMLButtonElement>('.message-inline-edit-cancel');
    expect(cancelBtn).not.toBeNull();
    act(() => {
      cancelBtn?.click();
    });

    expect(onEditPrompt).not.toHaveBeenCalled();
    expect(container.querySelector('.message-inline-edit-textarea')).toBeNull();
  });

  it('extracts plain text from multimodal content arrays without raw JSON stringification', () => {
    const multimodalMessage: Message = {
      role: 'user',
      content: [
        { type: 'text', text: 'Describe the contents of this image' },
        { type: 'image_url', image_url: { url: 'https://example.com/image.png' } },
      ],
      timestamp: 1700000000000,
    };

    root = render(
      <ChatMessageItem
        message={multimodalMessage}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
      />,
    );

    const messageText = container.querySelector('.message-text');
    expect(messageText).not.toBeNull();
    expect(messageText?.textContent).toContain('Describe the contents of this image');
    expect(messageText?.textContent).not.toContain('image_url');
    expect(messageText?.textContent).not.toContain('[{');
  });

  it('does not render ThinkingProcess when thinkingLog is empty during streaming', () => {
    const nonReasoningAssistantMessage: Message = {
      role: 'assistant',
      content: 'Standard stream chunk',
      timestamp: 1700000000000,
      thinkingLog: [],
    };

    root = render(
      <ChatMessageItem
        message={nonReasoningAssistantMessage}
        index={1}
        isStreaming={true}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
      />,
    );

    expect(container.querySelector('.thinking-process')).toBeNull();
  });

  it('labels Compare cost provenance and unknown costs after reload', () => {
    root = render(
      <ChatMessageItem
        message={{
          role: 'assistant', content: 'Compare', timestamp: 1700000000000,
          comparisonResults: {
            modelA: { model: 'model-a', content: 'A answer', cost: 0.0123, costStatus: 'settled', status: 'completed' },
            modelB: { model: 'model-b', content: 'B answer', costStatus: 'unknown', status: 'failed' },
          },
        }}
        index={0}
        isStreaming={false}
        isWaitingFirstToken={false}
        defaultModelColor='#4ECDC4'
        isMetadataExpanded={false}
        onToggleMetadata={vi.fn()}
      />,
    );

    const comparison = container.querySelector('.comparison-results-container');
    expect(comparison?.textContent).toContain('$0.0123 · settled');
    expect(comparison?.textContent).toContain('Cost unknown');
  });

  it('never rounds tiny charges down to zero or treats missing image pricing as free', () => {
    const message: Message = {
      role: 'assistant', content: 'Compare', timestamp: 1700000000000,
      comparisonResults: {
        modelA: { model: 'model-a', content: 'A', cost: 0.000012, costStatus: 'settled', status: 'completed' },
        modelB: { model: 'model-b', content: 'B', cost: NaN, costStatus: 'estimated', status: 'completed' },
      },
    };
    const props = { index: 0, isStreaming: false, isWaitingFirstToken: false,
      defaultModelColor: '#4ECDC4', isMetadataExpanded: false, onToggleMetadata: vi.fn() };
    root = render(<ChatMessageItem message={message} {...props} />);
    expect(container.querySelector('.comparison-results-container')?.textContent).toContain('$0.000012 · settled');
    expect(container.querySelector('.comparison-results-container')?.textContent).toContain('Cost unknown');
    act(() => root!.render(<ChatMessageItem message={{
      role: 'assistant', content: 'Image', timestamp: 1700000000000,
      metadata: { imageGeneration: { imageUrl: 'data:image/png;base64,AA==', prompt: 'sky',
        modelId: 'example-model', costUsd: NaN, isMock: false } },
    }} {...props} />));
    expect(container.querySelector('.generated-image-card')?.textContent).toContain('Cost unknown');
  });
});

describe('Responsive transcript interactions', () => {
  const defaults = { index: 1, isStreaming: false, isWaitingFirstToken: false,
    defaultModelColor: '#4ECDC4', isMetadataExpanded: false, onToggleMetadata: vi.fn() };
  const answer: Message = { role: 'assistant', content: 'An answer', timestamp: 1700000000000 };

  it('distinguishes a stopped partial response from a model that never answered', () => {
    root = render(<ChatMessageItem {...defaults} message={{ ...answer, comparisonResults: {
      modelA: { model: 'test-a', content: 'First words', status: 'stopped', hasResponse: true },
      modelB: { model: 'test-b', content: 'Stopped before arrival.', status: 'stopped', hasResponse: false },
    } }} />);
    expect(container.querySelector('.model-a [role=status]')?.textContent).toBe('Stopped · partial response');
    expect(container.querySelector('.model-b [role=status]')?.textContent).toBe('Stopped before a response');
    expect(container.querySelectorAll('.model-b button:enabled')).toHaveLength(0);
    expect(container.querySelector('.model-a button:enabled')?.textContent).toBe('Copy response');
    expect(container.querySelectorAll('.comparison-footer button[aria-pressed]:enabled')).toHaveLength(0);
  });

  it('restores a preferred response and allows inspection without changing the vote', () => {
    const onSelectComparisonPreference = vi.fn();
    root = render(<ChatMessageItem {...defaults} onSelectComparisonPreference={onSelectComparisonPreference}
      message={{ ...answer, comparisonResults: {
        modelA: { model: 'test-a', content: 'A draft', status: 'interrupted' },
        modelB: { model: 'test-b', content: 'B response', status: 'completed' }, preferred: 'B',
      } }} />);
    const switchA = container.querySelector<HTMLButtonElement>('[aria-label="Show model A"]')!;
    expect(container.querySelector('.model-b')?.getAttribute('data-selected')).toBe('true');
    expect(switchA.textContent).toContain('interrupted');
    act(() => switchA.click());
    expect(switchA.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.model-a')?.getAttribute('data-selected')).toBe('true');
    expect(container.querySelector('.model-a button[aria-pressed]')?.hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('.model-b button[aria-pressed]')?.getAttribute('aria-pressed')).toBe('true');
    expect(onSelectComparisonPreference).not.toHaveBeenCalled();
  });

  it('labels the synthesis and expands long participant arguments separately', () => {
    root = render(<ChatMessageItem {...defaults}
      message={{ ...answer, debateParticipants: [
        { model: 'gemini-3.8-flash', role: 'proposer', response: 'One'.repeat(180) + 'conclusion' },
        { model: 'gpt-6-sol', role: 'skeptic', response: 'An alternative', keyPoints: ['Missing data'] },
      ] }} />);
    expect(container.querySelector('.debate-synthesis')?.textContent).toContain('Debate synthesis');
    act(() => container.querySelector<HTMLButtonElement>('.debate-view-toggle')!.click());
    expect(container.textContent).toContain('Critical Skeptic');
    expect(container.textContent).toContain('Missing data');
    expect(container.textContent).not.toContain('conclusion');
    const expand = container.querySelector<HTMLButtonElement>('.debate-panel-expand')!;
    act(() => expand.click());
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('conclusion');
  });

  it('keeps one version navigator and recovers the selected version if clipboard access fails', async () => {
    const original = navigator.clipboard;
    Object.assign(navigator, { clipboard: undefined });
    try {
      root = render(<ChatMessageItem {...defaults}
        message={{ ...answer, metadata: { versions: [{ version: 1, content: 'First answer' }] } }} />);
      expect(container.querySelectorAll('[aria-label^="Previous"]')).toHaveLength(1);
      act(() => container.querySelector<HTMLButtonElement>('.prev-version')!.click());
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Copy response"]')!.click());
      expect(container.querySelector<HTMLTextAreaElement>('.copy-recovery-fallback textarea')?.value).toBe('First answer');
      expect(container.querySelector('.is-copied')).toBeNull();
    } finally {
      Object.assign(navigator, { clipboard: original });
    }
  });

  it('keeps actions available through an Escape-dismissible disclosure', () => {
    root = render(<ChatMessageItem {...defaults} message={answer} onBranch={vi.fn()} />);
    const details = container.querySelector<HTMLDetailsElement>('.message-more')!;
    expect(details.open).toBe(false);
    act(() => details.querySelector('summary')!.click());
    const branch = details.querySelector<HTMLButtonElement>('.message-branch-btn')!;
    branch.focus();
    act(() => { branch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(details.querySelector('summary'));
  });
});

it('keeps local evidence readable and gives only the web source an external link', () => {
  const message: Message = {
    role: 'assistant', content: 'See [1] and [2].', timestamp: 1700000000000,
    citations: [
      { id: 1, domain: 'Project', title: 'Quarterly release policy handbook (Section 2)', snippet: 'Local policy excerpt' },
      { id: 2, domain: 'a.example', title: 'Page A', url: 'https://a.example/', snippet: 'Web excerpt' },
    ],
  };
  root = render(<ChatMessageItem message={message} index={0} isStreaming={false}
    isWaitingFirstToken={false} defaultModelColor='#4ECDC4'
    isMetadataExpanded={false} onToggleMetadata={vi.fn()} />);
  const sources = container.querySelector('.message-citations-list')!;
  expect(sources.querySelectorAll('a')).toHaveLength(1);
  expect(sources.querySelector('a')?.getAttribute('href')).toBe('https://a.example/');
  expect(sources.querySelector('a')?.textContent).toContain('[2]');
  expect(sources.querySelector('summary')?.textContent).toContain('[1]');
  const summary = sources.querySelector('summary')!;
  act(() => summary.click());
  expect(sources.querySelector('details')?.open).toBe(true);
  expect(sources.querySelector('details')?.textContent).toContain('Quarterly release policy handbook (Section 2)');
  expect(sources.querySelector('details')?.textContent).toContain('Local policy excerpt');
});
