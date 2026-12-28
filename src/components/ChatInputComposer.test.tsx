// src/components/ChatInputComposer.test.tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatInputComposer } from './ChatInputComposer';
import { SEND_BLOCKED_TITLES } from './chatTypes';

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

describe('ChatInputComposer', () => {
  const defaultProps = {
    input: '',
    inputRef: { current: null } as React.RefObject<HTMLTextAreaElement>,
    onChange: vi.fn(),
    onKeyDown: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    isStreaming: false,
    isWaitingFirstToken: false,
    sendBlockedReason: 'empty' as const,
    sendBlockedTitles: SEND_BLOCKED_TITLES,
    hasPendingVideoUploads: false,
    draftAttachments: [],
    onRemoveAttachment: vi.fn(),
    onClearAllAttachments: vi.fn(),
    onFileSelect: vi.fn(),
    onMultipleFiles: vi.fn(),
    manualModelOverride: null,
    currentModel: 'gemini-3.8-flash' as const,
    debateSelection: 'off' as const,
    enabledProviders: new Set(['opencode' as const]),
    routes: [],
    preferences: {
      favoriteModels: ['gemini-3.8-flash' as const],
      hiddenModels: [],
      activeProviderFilter: 'all' as const,
      toggleFavorite: vi.fn(),
      toggleModelVisibility: vi.fn(),
      setModelVisible: vi.fn(),
      setProviderFilter: vi.fn(),
      isFavorite: vi.fn(() => true),
      isModelHidden: vi.fn(() => false),
    },
    onModelSelect: vi.fn(),
    onClearOverride: vi.fn(),
    onOpenProviderSettings: vi.fn(),
    openRoutingDebateMenu: vi.fn(),
    showPromptStarters: true,
    promptStarters: [
      { title: 'Quick Plan', prompt: 'Create a plan' },
    ],
    onSelectPromptStarter: vi.fn(),
    streamOutcome: null,
    contextExcludedCount: 0,
    duplicateNotice: null,
    composerValidationView: null,
  };

  it('renders input with prompt starters and handles selection', () => {
    const onSelectPromptStarter = vi.fn();
    root = render(
      <ChatInputComposer
        {...defaultProps}
        onSelectPromptStarter={onSelectPromptStarter}
      />,
    );

    const starterBtn = container.querySelector<HTMLButtonElement>('.prompt-starter-chip');
    expect(starterBtn?.textContent).toContain('Quick Plan');
    act(() => {
      starterBtn?.click();
    });
    expect(onSelectPromptStarter).toHaveBeenCalledWith('Create a plan');
  });

  it('keeps the file picker mounted and closes the tools dialog before handing off focus', () => {
    const onOpenImageGen = vi.fn(() => expect(dialog.open).toBe(false));
    root = render(<ChatInputComposer {...defaultProps} onOpenImageGen={onOpenImageGen} />);
    const dialog = container.querySelector<HTMLDialogElement>('.composer-tools-dialog')!;
    const trigger = container.querySelector<HTMLButtonElement>('.add-tools')!;
    const input = dialog.querySelector('input[type=file]');
    expect(input).not.toBeNull();
    expect(dialog.open).toBe(false);
    // jsdom has no top layer. Exercise the component's calls, with native
    // focus management and Escape covered in the browser.
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    act(() => trigger.click());
    expect(dialog.open).toBe(true);
    act(() => dialog.querySelector<HTMLButtonElement>('.image-gen-btn')!.click());
    expect(onOpenImageGen).toHaveBeenCalledOnce();
    expect(dialog.querySelector('input[type=file]')).toBe(input);
  });

  it('exposes active switches directly and freezes tools while the request is pending', () => {
    const onToggleResearch = vi.fn();
    const props = { ...defaultProps, researchMode: true, onToggleResearch, onToggleWebSearch: vi.fn() };
    root = render(<ChatInputComposer {...props} />);
    const chip = container.querySelector<HTMLButtonElement>('.composer-active-tools button')!;
    expect(chip.getAttribute('aria-label')).toBe('Turn off Research');
    expect(container.querySelectorAll('.composer-active-tools button')).toHaveLength(1);
    act(() => chip.click());
    expect(onToggleResearch).toHaveBeenCalledOnce();
    act(() => root!.render(<ChatInputComposer {...props} isSendPending />));
    expect(chip.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('.add-tools')!.disabled).toBe(true);
    act(() => chip.click());
    expect(onToggleResearch).toHaveBeenCalledOnce();
  });

  it('disables send button and reflects sendBlockedReason aria-label when empty', () => {
    root = render(<ChatInputComposer {...defaultProps} sendBlockedReason='empty' />);

    const sendBtn = container.querySelector<HTMLButtonElement>('.send-button')!;
    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.getAttribute('aria-label')).toBe(SEND_BLOCKED_TITLES.empty);
  });

  it('explains that a saved disabled provider needs enabling in settings', () => {
    const onOpenProviderSettings = vi.fn();
    root = render(
      <ChatInputComposer
        {...defaultProps}
        providerSetupBlocked
        providerSetupNeedsEnable
        onOpenProviderSettings={onOpenProviderSettings}
      />,
    );

    const status = container.querySelector('.provider-setup-composer-status');
    expect(status?.textContent).toContain('Sending is paused. Enable a provider in Provider Settings to send. Your draft stays here.');
    const settingsButton = status?.querySelector<HTMLButtonElement>('button');
    expect(settingsButton?.textContent).toBe('Provider Settings');
    act(() => settingsButton?.click());
    expect(onOpenProviderSettings).toHaveBeenCalledOnce();
  });

  it('keeps the live region between start, drafts, receipts and cancellations', () => {
    root = render(<ChatInputComposer {...defaultProps} />);
    const live = container.querySelector('#composer-stream-status[aria-live="polite"][aria-atomic="true"]:not([role])');
    expect(live?.textContent).toBe('');
    act(() => root!.render(<ChatInputComposer {...defaultProps} isStreaming />));
    expect(live?.textContent).toContain('Receiving a response');
    const running = live?.textContent;
    act(() => root!.render(<ChatInputComposer {...defaultProps} input='another draft' isStreaming />));
    expect(live?.textContent).toBe(running);
    act(() => root!.render(<ChatInputComposer {...defaultProps} streamOutcome={{ status: 'receipt' }} />));
    expect(live).toBe(container.querySelector('#composer-stream-status'));
    expect(live?.textContent).toBe('Response complete. Usage recording pending.');
    act(() => root!.render(<ChatInputComposer {...defaultProps} streamOutcome={{
      status: 'receipt', settlementState: 'settled', settledUsd: 0.000015,
    }} />));
    expect(live?.textContent).toBe('Response complete. Usage recorded at $0.000015.');
    act(() => root!.render(<ChatInputComposer {...defaultProps} streamOutcome={{
      status: 'comparison', completedResponses: 1,
    }} />));
    expect(live?.textContent).toBe('Comparison ended. 1 of 2 responses complete. Check each receipt for charges.');
    expect(container.querySelector('.stream-outcome')).toBeNull();
    act(() => root!.render(<ChatInputComposer {...defaultProps} streamOutcome={{ status: 'cancelled' }} />));
    expect(live?.textContent).toBe('Response stopped');
  });

  it('shows stop button and streaming status during active generation', () => {
    const onStop = vi.fn();
    root = render(
      <ChatInputComposer
        {...defaultProps}
        isStreaming
        sendBlockedReason='streaming'
        onStop={onStop}
      />,
    );

    const stopBtn = container.querySelector<HTMLButtonElement>('.stop-button')!;
    expect(stopBtn).not.toBeNull();
    act(() => {
      stopBtn.focus();
      stopBtn.click();
    });
    expect(document.activeElement).toBe(defaultProps.inputRef.current);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('renders interrupted stream outcome with explicit error message and receipt details', () => {
    root = render(
      <ChatInputComposer
        {...defaultProps}
        streamOutcome={{
          status: 'interrupted',
          executionId: 'ex-int-99',
          settlementState: 'settled',
          receiptStatus: 'started',
          error: 'Connection closed prematurely before the response completed.',
        }}
      />,
    );

    const outcome = container.querySelector('.stream-outcome');
    expect(outcome).not.toBeNull();
    expect(outcome?.textContent).toContain('Connection closed prematurely before the response completed.');
    expect(outcome?.textContent).not.toContain('Usage recording pending');
    expect(outcome?.textContent).toContain('Settlement: settled');
    expect(outcome?.textContent).toContain('Status: started');
    expect(outcome?.textContent).toContain('Execution: ex-int-99');
  });

  it('renders failed and indeterminate execution outcomes truthfully', () => {
    root = render(
      <ChatInputComposer
        {...defaultProps}
        streamOutcome={{
          status: 'receipt',
          executionId: 'ex-fail-1',
          settlementState: 'released',
          receiptStatus: 'failed',
          terminalOutcome: 'upstream_timeout',
          error: 'The model provider timed out while generating a response.',
        }}
      />,
    );

    const outcome = container.querySelector('.stream-outcome');
    expect(outcome?.textContent).toContain('The model provider timed out while generating a response.');
    expect(outcome?.textContent).toContain('Status: failed');
    expect(outcome?.textContent).toContain('Outcome: upstream_timeout');
  });
});
