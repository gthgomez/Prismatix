import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SpendTracker } from './SpendTracker';

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('../lib/supabase', () => ({ supabase: { auth: { getSession } } }));
vi.mock('../config', () => ({ CONFIG: { SUPABASE_URL: 'http://127.0.0.1:54321' } }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getSession.mockReset();
});

it('excludes conflicting categories and clears yesterday’s total at UTC midnight even when the session lock is unavailable', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T23:59:50Z'));
  const target = document.createElement('div');
  document.body.appendChild(target);
  const root = createRoot(target);
  const data = { session: { user: { id: 'fixture-account' }, access_token: 'isolated-fixture' } };
  getSession.mockResolvedValue({ data });
  const bucket = { settled: 1, pending: 0.01, estimatedLegacy: 0 };
  let today = 1;
  const transport = vi.fn().mockImplementation(async () => ({ ok: true, json: async () => ({
    today, thisWeek: 1, thisMonth: 1, allTime: 1, lastMessageCost: 1, messageCount: 1,
    qualified: { today: bucket, thisWeek: bucket, thisMonth: bucket, allTime: bucket },
  }) }));
  vi.stubGlobal('fetch', transport);
  const amount = () => target.querySelector('.spend-pill-value')!.textContent;
  try {
    await act(async () => root.render(<SpendTracker userId='fixture-account' refreshKey={0} />));
    await act(async () => vi.advanceTimersByTimeAsync(9_999));
    act(() => target.querySelector<HTMLButtonElement>('.spend-pill')!.click());
    expect(amount()).toBe('$1.00');
    expect(target.querySelector('.spend-card-breakdown')).toBeNull();
    expect(target.textContent).toContain('consistent status breakdown is unavailable');
    getSession.mockRejectedValueOnce(new Error('Authentication lock unavailable'));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(amount()).toBe('—');
    expect(target.querySelector('.spend-pill-state')!.textContent).toBe('Unavailable');
    expect(target.querySelector('.spend-card')!.textContent).not.toContain('$1.00');
    today = 0.000001;
    await act(async () => target.querySelector<HTMLButtonElement>('.spend-retry-btn')!.click());
    expect(amount()).toBe('$0.000001');
  } finally {
    act(() => root.unmount());
    target.remove();
  }
});
