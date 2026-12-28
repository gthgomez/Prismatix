// src/components/ChatInterface.draftRecovery.test.tsx
// F02: Lossless failed-send recovery and retry without duplication.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { User } from '@supabase/supabase-js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: null }, error: null })) },
  },
}));

vi.mock('../services/conversationService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/conversationService')>();
  return {
    ...actual,
    listConversations: vi.fn(async () => []),
    loadConversation: vi.fn(async () => []),
    signAttachment: vi.fn(async () => null),
    deleteConversation: vi.fn(async () => {}),
  };
});

vi.mock('../services/financeTracker', async (load) => ({
  ...await load<typeof import('../services/financeTracker')>(),
  fetchServerDailyTotal: vi.fn(async () => 0),
}));

vi.mock('../hooks/useProviderPlugins', async () => {
  const { servingRouteFixture } = await import('../../tests/helpers/serving-route-fixtures');
  const route = servingRouteFixture();
  const plugins = {
    routes: [route],
    providers: [{ id: route.provider, label: 'OpenAI', enabled: true, hasKey: true, status: 'enabled' }],
    enabledProviders: new Set([route.provider]), defaultProvider: route.provider,
    isVerified: true, isConfigured: true, verificationStatus: 'verified', loading: false,
  };
  return { useProviderPlugins: () => plugins };
});

vi.mock('../smartFetch', async load => ({
  ...await load<typeof import('../smartFetch')>(),
  askPrismatix: vi.fn(),
}));

import { askPrismatix } from '../smartFetch';

import { ChatInterface } from './ChatInterface';

const TEST_USER = {
  id: 'uuuuuuuu-uuuu-4uuu-8uuu-uuuuuuuuuuuu',
  email: 'tester@prismatix.test',
  user_metadata: {},
} as User;

function renderInto(container: HTMLElement, ui: ReactNode): Root {
  const root = createRoot(container);
  act(() => root.render(ui));
  return root;
}

async function flush(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function setInputValue(input: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value'
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('ChatInterface Draft Recovery (F02)', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = null;
    }
    container.remove();
  });

  it('preserves failed draft in memory without leaking raw prompt into localStorage', async () => {
    // Simulate router failing with network error
    vi.mocked(askPrismatix).mockRejectedValueOnce(new Error('Network connection timeout'));

    root = renderInto(
      container,
      <ChatInterface user={TEST_USER} onSignOut={async () => {}} />
    );
    await flush(100);

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();

    const sensitivePrompt = 'My secret quarterly strategy prompt 12345';
    act(() => {
      if (textarea) setInputValue(textarea, sensitivePrompt);
    });
    await flush();

    const send = container.querySelector<HTMLButtonElement>('.send-button')!;
    expect(send.disabled).toBe(false);
    act(() => send.click());
    await flush();
    expect(askPrismatix).toHaveBeenCalledTimes(1);
    expect(textarea?.value).toBe(sensitivePrompt);
    expect(container.querySelector('.draft-recovery-bar')?.textContent).toContain('Restore draft');

    // Verify localStorage has not stored the prompt
    expect(localStorage.getItem('prismatix_draft')).toBeNull();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        expect(localStorage.getItem(key)).not.toContain(sensitivePrompt);
      }
    }
  });

  it('offers tab-stored text only to its account without dispatching a request', async () => {
    sessionStorage.setItem(`prismatix.failed-turn.${TEST_USER.id}`, 'Reloaded draft text');
    const otherUser = { ...TEST_USER, id: 'different-account' };
    root = renderInto(container, <ChatInterface user={otherUser} onSignOut={async () => {}} />);
    await flush();
    expect(container.textContent).not.toContain('Restore draft');

    act(() => root?.render(<ChatInterface user={TEST_USER} onSignOut={async () => {}} />));
    await flush();
    const recovery = container.querySelector('.draft-recovery-bar');
    expect(recovery?.textContent).toContain('Restore draft');
    expect(recovery?.querySelector('.draft-recovery-retry-btn')).toBeNull();
    act(() => recovery?.querySelector<HTMLButtonElement>('.draft-recovery-restore-btn')?.click());
    expect(container.querySelector<HTMLTextAreaElement>('textarea.chat-input')?.value).toBe('Reloaded draft text');
    expect(sessionStorage.getItem(`prismatix.failed-turn.${TEST_USER.id}`)).toBeNull();
    expect(askPrismatix).not.toHaveBeenCalled();
  });

  it('displays draft recovery alert banner when a send fails', async () => {
    vi.mocked(askPrismatix).mockRejectedValueOnce(new Error('Failed to connect to router'));

    root = renderInto(
      container,
      <ChatInterface user={TEST_USER} onSignOut={async () => {}} />
    );
    await flush(100);

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();

    act(() => {
      if (textarea) setInputValue(textarea, 'Draft to recover');
    });
    await flush();

    const send = container.querySelector<HTMLButtonElement>('.send-button')!;
    expect(send.disabled).toBe(false);
    act(() => send.click());
    await flush();
    expect(askPrismatix).toHaveBeenCalledTimes(1);
    const recoveryBanner = container.querySelector('.draft-recovery-bar');
    expect(recoveryBanner?.getAttribute('role')).toBe('alert');
    expect(recoveryBanner?.textContent).toContain('Restore draft');
    expect(recoveryBanner?.textContent).toContain('Retry');
    act(() => recoveryBanner!.querySelector<HTMLButtonElement>('.draft-recovery-restore-btn')!.click());
    expect(textarea?.value).toBe('Draft to recover');
    expect(container.querySelector('.draft-recovery-bar')).toBeNull();
    expect(askPrismatix).toHaveBeenCalledTimes(1);
  });
});
