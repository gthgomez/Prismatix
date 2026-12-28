import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

type PauseReason = 'provider' | 'storage' | null;

// A default gateway is only a ranking preference on the server. Removing it
// must not implicitly opt this account into sending via other paid routes.
export function useAutoPause(userId?: string | null) {
  const key = userId ? `prismatix.autoPaused.${userId}` : null;
  const read = useCallback((): PauseReason => {
    if (!key) return null;
    try {
      if (localStorage.getItem(key) === '1' || sessionStorage.getItem(key) === '1') return 'provider';
      // A browser can allow reads after rejecting every write (e.g. quota).
      // Absence of the marker then says nothing about previous consent.
      // Probe a separate name so a racing tab cannot erase a real pause.
      const probe = key + '.probe';
      localStorage.setItem(probe, '1');
      const writable = localStorage.getItem(probe) === '1';
      localStorage.removeItem(probe);
      return writable ? null : 'storage';
    } catch {
      // When persistence is unavailable, require a deliberate choice per session.
      return 'storage';
    }
  }, [key]);
  const [pauseReason, setPaused] = useState(read);
  useLayoutEffect(() => { setPaused(read()); }, [read]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setPaused(read());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key, read]);

  const setAutoPaused = useCallback((next: boolean) => {
    setPaused(next ? 'provider' : null);
    if (!key) return;
    let localWrite = false;
    try {
      if (next) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
      localWrite = true;
    } catch {
      // A full local store can still allow a tab-scoped pause across reloads.
    }
    try {
      if (next && !localWrite) sessionStorage.setItem(key, '1');
      else sessionStorage.removeItem(key);
    } catch {
      // Keep the in-memory choice when the browser denies both stores.
    }
  }, [key]);
  return { paused: pauseReason !== null, pauseReason, setAutoPaused };
}
