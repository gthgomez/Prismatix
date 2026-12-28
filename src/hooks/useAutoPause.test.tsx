import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useAutoPause } from './useAutoPause';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function Account({ user }: { user: string }) {
  const { paused, setAutoPaused } = useAutoPause(user);
  return <button onClick={() => setAutoPaused(!paused)}>{paused ? 'paused' : 'active'}</button>;
}

it('scopes Auto consent by account and reacts to cross-tab disablement', () => {
  const target = document.createElement('div');
  const root = createRoot(target);
  const show = (user: string) => act(() => root.render(<Account user={user} />));
  try {
    show('one');
    act(() => target.querySelector('button')!.click());
    expect(target.textContent).toBe('paused');
    show('two');
    expect(target.textContent).toBe('active');
    const key = 'prismatix.autoPaused.two';
    localStorage.setItem(key, '1');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
    expect(target.textContent).toBe('paused');
    act(() => target.querySelector('button')!.click());
    expect(target.textContent).toBe('active');
    show('one');
    expect(target.textContent).toBe('paused');
  } finally { act(() => root.unmount()); }
});

it('retains a pause across a reload in this tab when local storage reaches its quota', () => {
  const target = document.createElement('div');
  const root = createRoot(target);
  try {
    act(() => root.render(<Account user='one' />));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Storage full'); });
    act(() => target.querySelector('button')!.click());
    expect(sessionStorage.getItem('prismatix.autoPaused.one')).toBe('1');
    act(() => root.render(null));
    act(() => root.render(<Account user='one' />));
    expect(target.textContent).toBe('paused');
  } finally { act(() => root.unmount()); }
});

it('requires renewed consent on each load when both stores accept reads and reject writes', () => {
  const target = document.createElement('div');
  const root = createRoot(target);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded'); });
  try {
    act(() => root.render(<Account user='one' />));
    expect(target.textContent).toBe('paused');
    act(() => target.querySelector('button')!.click());
    expect(target.textContent).toBe('active');
    act(() => root.render(null));
    act(() => root.render(<Account user='one' />));
    expect(target.textContent).toBe('paused');
  } finally { act(() => root.unmount()); }
});
