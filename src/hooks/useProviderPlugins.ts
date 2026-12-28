// src/hooks/useProviderPlugins.ts
// Loads the signed-in user's provider plug-in state (which providers are on,
// which have keys, and which is the default gateway). Owns all mutations so the
// model picker and the settings panel share one source of truth.
//
// Server-authoritative: no optimistic state. Mutations return their saved
// payload state so callers can distinguish a saved key from verified inventory.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProviderKeyStatus, ProviderSettingsPayload, ProviderState } from '../types';
import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import type { ProviderId } from '../providerRegistry';
import { connectionEnabled, eligibleRoutes, hasCurrentPricing, inventoryExpired, nextExpiry, verifiedInventory } from '../providerEligibility';
import { useAutoPause } from './useAutoPause';
import {
  deleteProviderKey,
  fetchProviderSettings,
  setDefaultProvider,
  refreshProviderInventory,
  setProviderEnabled,
  setProviderKey,
  validateProviderKey,
  type ProviderValidationResult,
} from '../services/providerSettings';

export interface ProviderPlugins {
  providers: ProviderState[];
  routes: ServingRoute[];
  defaultProvider: ProviderId | null;
  enabledProviders: ReadonlySet<ProviderId>;
  autoPaused?: boolean;
  autoPauseReason?: 'provider' | 'storage' | null;
  resumeAuto?: () => void;
  outdatedProviders?: ReadonlySet<ProviderId>;
  isConfigured: boolean;
  isVerified: boolean;
  verifiedProviders?: ReadonlySet<ProviderId>;
  verificationStatus: 'unverified' | 'verified' | 'unavailable' | 'invalid';
  verificationLoading: boolean;
  verifyEnabledProviders: (provider?: ProviderId) => Promise<boolean>;
  invalidateVerification: () => void;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setEnabled: (provider: ProviderId, enabled: boolean) => Promise<boolean>;
  setKey: (provider: ProviderId, apiKey: string, validation?: { status: ProviderKeyStatus; message?: string; stale?: boolean; clientAccountGeneration?: number }) => Promise<ProviderKeySaveResult>;
  removeKey: (provider: ProviderId) => Promise<boolean>;
  refreshInventory: (provider: ProviderId) => Promise<boolean>;
  setDefault: (provider: ProviderId) => Promise<boolean>;
  validateKey: (provider: ProviderId, apiKey?: string) => Promise<ProviderValidationResult>;
}

export interface ProviderKeySaveResult {
  saved: boolean;
  verified: boolean;
  inventoryStatus?: ProviderState['inventoryStatus'];
  availableModelCount?: number;
  qualifiedModelCount?: number;
}

export function useProviderPlugins(userId?: string | null): ProviderPlugins {
  const [payload, setPayload] = useState<ProviderSettingsPayload | null>(null);
  const [statuses, setStatuses] = useState<Record<string, { status: ProviderKeyStatus; message?: string }>>({});
  const [loading, setLoading] = useState(true);
  const [verificationLoading, setVerificationLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { paused, pauseReason, setAutoPaused } = useAutoPause(userId);
  const [inventoryClock, setInventoryClock] = useState(Date.now);

  useEffect(() => {
    if (!payload) return;
    const expiry = nextExpiry(payload);
    if (expiry === undefined) return;
    const timer = window.setTimeout(() => setInventoryClock(Date.now()),
      Math.max(0, Math.min(expiry - Date.now(), 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [payload, inventoryClock]);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const accountGenerationRef = useRef(0);
  const currentUserIdRef = useRef(userId);
  const validationSequenceRef = useRef<Record<string, number>>({});
  const verificationRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyPayload = useCallback((next: ProviderSettingsPayload) => {
    setPayload(next);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!userId) {
      seqRef.current += 1;
      setPayload(null);
      setStatuses({});
      setError(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    const accountGeneration = accountGenerationRef.current;
    validationSequenceRef.current = {};
    verificationRequestRef.current += 1;
    setVerificationLoading(false);
    setLoading(true);
    try {
      const next = await fetchProviderSettings(userId);
      if (seq !== seqRef.current || accountGeneration !== accountGenerationRef.current || !mountedRef.current) return;
      setStatuses({});
      applyPayload(next);
    } catch (err) {
      if (seq !== seqRef.current || accountGeneration !== accountGenerationRef.current || !mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'provider_settings_failed');
    } finally {
      if (seq === seqRef.current && accountGeneration === accountGenerationRef.current && mountedRef.current) setLoading(false);
    }
  }, [applyPayload, userId]);

  // Reload when the account changes; clear state so the previous account's key
  // metadata is never shown for the next one.
  useLayoutEffect(() => {
    if (currentUserIdRef.current !== userId) {
      currentUserIdRef.current = userId;
      accountGenerationRef.current += 1;
      seqRef.current += 1;
      validationSequenceRef.current = {};
      verificationRequestRef.current += 1;
      setPayload(null);
      setStatuses({});
      setError(null);
      setVerificationLoading(false);
      setLoading(true);
    }
    void refresh();
  }, [refresh, userId]);

  const checkedProviders = useMemo(() => {
    const raw = payload?.providers ?? [];
    return raw.map((p) => {
      const override = statuses[p.id];
      if (!override) return p;
      return {
        ...p,
        status: override.status,
        statusMessage: override.message,
      };
    });
  }, [payload, statuses]);

  const { routes, providers, enabledProviders, outdatedProviders } = useMemo(() => {
    const now = Math.max(inventoryClock, Date.now());
    const routes = payload ? eligibleRoutes({ ...payload, providers: checkedProviders }, now) : [];
    const enabledProviders = new Set(checkedProviders.filter((item) => connectionEnabled(item, now)).map((p) => p.id));
    const outdatedProviders = new Set<ProviderId>((payload?.routes ?? [])
      .filter((route) => route && !hasCurrentPricing(route, now)).map((route) => route.provider));
    const providers = checkedProviders.map((provider) => {
      if (provider.id === 'brave') return provider;
      if (inventoryExpired(provider, now)) outdatedProviders.add(provider.id);
      const count = routes.filter((route) => route.provider === provider.id).length;
      const enabled = count > 0;
      return {
        ...provider,
        userEnabled: provider.userEnabled ?? provider.enabled,
        defaultProvider: enabled && provider.defaultProvider,
        qualifiedModelCount: count,
        enabled,
      };
    });
    return { routes, providers, enabledProviders, outdatedProviders };
  }, [checkedProviders, inventoryClock, payload]);
  const isConfigured = routes.length > 0;
  const defaultProvider = routes.some((route) => route.provider === payload?.defaultProvider)
    ? payload?.defaultProvider ?? null : null;

  const enabledKeyProviders = useMemo(
    () => providers.filter((provider) => provider.id !== 'brave' && provider.hasKey && (provider.userEnabled ?? provider.enabled)),
    [providers],
  );
  const isVerified = isConfigured && enabledKeyProviders.length > 0
    && enabledKeyProviders.every((provider) => statuses[provider.id]?.status === 'enabled');
  const verificationStatus: ProviderPlugins['verificationStatus'] = isVerified
    ? 'verified'
    : enabledKeyProviders.some((provider) => provider.status === 'invalid_revoked')
      ? 'invalid'
      : enabledKeyProviders.some((provider) => provider.status === 'unavailable')
        ? 'unavailable'
        : 'unverified';

  const mutate = useCallback(
    async (fn: () => Promise<ProviderSettingsPayload>): Promise<ProviderSettingsPayload | null> => {
      const seq = ++seqRef.current;
      const accountGeneration = accountGenerationRef.current;
      // A closed dialog must not let a send race a pending key or account change.
      if (isConfigured) setLoading(true);
      try {
        const next = await fn();
        if (seq !== seqRef.current || accountGeneration !== accountGenerationRef.current || !mountedRef.current) return null;
        applyPayload(next);
        return next;
      } catch (err) {
        if (seq === seqRef.current && accountGeneration === accountGenerationRef.current && mountedRef.current) {
          setError(err instanceof Error ? err.message : 'provider_settings_failed');
        }
        return null;
      } finally {
        if (seq === seqRef.current && accountGeneration === accountGenerationRef.current && mountedRef.current) setLoading(false);
      }
    },
    [applyPayload, isConfigured],
  );

  const validateKeyHandler = useCallback(
    async (provider: ProviderId, apiKey?: string): Promise<ProviderValidationResult> => {
      const accountGeneration = accountGenerationRef.current;
      const validationSequence = (validationSequenceRef.current[provider] ?? 0) + 1;
      validationSequenceRef.current[provider] = validationSequence;
      const isCurrentRequest = () => mountedRef.current
        && accountGeneration === accountGenerationRef.current
        && validationSequenceRef.current[provider] === validationSequence;
      const staleResult = (): ProviderValidationResult => ({
        provider,
        status: 'unavailable',
        message: accountGeneration !== accountGenerationRef.current
          ? 'The signed-in account changed while the provider check was running. Verify again for this account.'
          : 'A newer provider check replaced this result. Verify again before sending.',
        stale: true,
      });
      try {
        if (!userId) return staleResult();
        const response = await validateProviderKey(userId, provider, apiKey);
        // Older Edge versions used this saved-only result for providers with no
        // metadata check. It is not evidence that a credential was verified.
        const result: ProviderValidationResult = response.status === 'enabled' && response.message === 'Key saved'
          ? { ...response, status: 'unknown' }
          : response;
        if (!isCurrentRequest()) return staleResult();
        if (!apiKey && mountedRef.current) {
          setStatuses((prev) => ({
            ...prev,
            [provider]: { status: result.status, message: result.message },
          }));
        }
        return { ...result, clientAccountGeneration: accountGeneration };
      } catch (err) {
        if (!isCurrentRequest()) return staleResult();
        const fallback: ProviderValidationResult = {
          provider,
          status: 'unavailable',
          message: err instanceof Error ? err.message : 'Validation failed',
        };
        if (!apiKey && mountedRef.current) {
          setStatuses((prev) => ({
            ...prev,
            [provider]: { status: 'unavailable', message: fallback.message },
          }));
        }
        return { ...fallback, clientAccountGeneration: accountGeneration };
      }
    },
    [userId],
  );

  const verifyEnabledProviders = useCallback(async (provider?: ProviderId): Promise<boolean> => {
    const accountGeneration = accountGenerationRef.current;
    const verificationRequest = ++verificationRequestRef.current;
    const targets = checkedProviders.filter((candidate) => candidate.id !== 'brave' && candidate.hasKey && (candidate.userEnabled ?? candidate.enabled)
      && (!provider || candidate.id === provider));
    if (targets.length === 0) return false;
    setVerificationLoading(true);
    try {
      const results: ProviderKeyStatus[] = [];
      for (const target of targets) {
        if (accountGeneration !== accountGenerationRef.current || verificationRequest !== verificationRequestRef.current || !mountedRef.current) return false;
        if (target.enabled || !userId) {
          results.push((await validateKeyHandler(target.id)).status);
          continue;
        }
        // Refresh a saved connection without an eligible inventory. Checking
        // metadata alone does not update the routes available for dispatch.
        const next = await mutate(() => refreshProviderInventory(target.id, userId));
        const ready = next && verifiedInventory(next, target.id);
        if (ready && accountGeneration === accountGenerationRef.current
            && verificationRequest === verificationRequestRef.current && mountedRef.current) {
          setStatuses((prev) => ({ ...prev, [target.id]: { status: 'enabled' } }));
        }
        results.push(ready ? 'enabled' : 'unknown');
      }
      if (accountGeneration !== accountGenerationRef.current || verificationRequest !== verificationRequestRef.current || !mountedRef.current) return false;
      return results.length > 0 && results.every((status) => status === 'enabled');
    } finally {
      if (accountGeneration === accountGenerationRef.current && verificationRequest === verificationRequestRef.current && mountedRef.current) setVerificationLoading(false);
    }
  }, [checkedProviders, mutate, userId, validateKeyHandler]);

  const invalidateVerification = useCallback(() => {
    validationSequenceRef.current = {};
    verificationRequestRef.current += 1;
    setVerificationLoading(false);
    setStatuses({});
  }, []);

  const clearProviderVerification = useCallback((provider: ProviderId) => {
    validationSequenceRef.current[provider] = (validationSequenceRef.current[provider] ?? 0) + 1;
    setStatuses((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
  }, []);

  const setKeyHandler = useCallback(async (
    provider: ProviderId,
    apiKey: string,
    validation?: { status: ProviderKeyStatus; message?: string; stale?: boolean; clientAccountGeneration?: number },
  ): Promise<ProviderKeySaveResult> => {
    if (validation && (validation.status === 'invalid_revoked' || validation.stale
      || validation.clientAccountGeneration !== accountGenerationRef.current)) return { saved: false, verified: false };
    const accountGeneration = accountGenerationRef.current;
    if (!userId) return { saved: false, verified: false };
    const savedPayload = await mutate(() => setProviderKey(provider, apiKey, userId));
    if (!savedPayload || accountGeneration !== accountGenerationRef.current) return { saved: false, verified: false };
    const savedProvider = savedPayload.providers.find((candidate) => candidate.id === provider);
    if (!savedProvider?.hasKey) return { saved: false, verified: false };
    const verified = verifiedInventory(savedPayload, provider);
    const returnedStatus: ProviderKeyStatus = verified ? 'enabled'
      : savedProvider?.inventoryStatus === 'restricted' ? 'restricted'
      : savedProvider?.inventoryStatus === 'unavailable' ? 'unavailable'
      : savedProvider?.inventoryStatus === 'invalid_revoked' ? 'invalid_revoked'
      : 'unknown';
    validationSequenceRef.current[provider] = (validationSequenceRef.current[provider] ?? 0) + 1;
    setStatuses((prev) => ({
      ...prev,
      [provider]: verified
        ? { status: 'enabled', message: 'Provider inventory verified after saving the key.' }
        : { status: returnedStatus, message: savedProvider?.statusMessage ?? validation?.message },
    }));
    return {
      saved: true,
      verified,
      inventoryStatus: savedProvider?.inventoryStatus,
      availableModelCount: savedProvider?.availableModelCount,
      qualifiedModelCount: eligibleRoutes(savedPayload).filter((route) => route.provider === provider).length,
    };
  }, [mutate, userId]);

  const setEnabledHandler = useCallback(async (provider: ProviderId, enabled: boolean): Promise<boolean> => {
    if (!userId) return false;
    const accountGeneration = accountGenerationRef.current;
    // Persist intent before the mutation. A lost response cannot tell us that
    // the default is still enabled. Only an explicit choice can resume Auto.
    if (!enabled && provider === defaultProvider) setAutoPaused(true);
    const saved = await mutate(() => setProviderEnabled(provider, enabled, userId));
    if (!saved || accountGeneration !== accountGenerationRef.current) return false;
    const current = saved.providers.find((item) => item.id === provider);
    if (!current || (current.userEnabled ?? current.enabled) !== enabled) return false;
    // A switch changes user intent, never the validity of a rejected credential.
    if (statuses[provider]?.status !== 'invalid_revoked') clearProviderVerification(provider);
    return true;
  }, [clearProviderVerification, defaultProvider, mutate, setAutoPaused, statuses, userId]);

  const removeKeyHandler = useCallback(async (provider: ProviderId): Promise<boolean> => {
    if (!userId) return false;
    const accountGeneration = accountGenerationRef.current;
    if (provider === defaultProvider) setAutoPaused(true);
    const removed = await mutate(() => deleteProviderKey(provider, userId));
    if (!removed || accountGeneration !== accountGenerationRef.current ||
        removed.providers.some((item) => item.id === provider && item.hasKey)) return false;
    clearProviderVerification(provider);
    return true;
  }, [clearProviderVerification, defaultProvider, mutate, setAutoPaused, userId]);

  const refreshInventoryHandler = useCallback(async (provider: ProviderId): Promise<boolean> => {
    if (!userId || provider === 'brave') return false;
    const accountGeneration = accountGenerationRef.current;
    const updated = await mutate(() => refreshProviderInventory(provider, userId));
    if (!updated || accountGeneration !== accountGenerationRef.current) return false;
    clearProviderVerification(provider);
    if (verifiedInventory(updated, provider)) {
      setStatuses((prev) => ({ ...prev, [provider]: { status: 'enabled' } }));
    }
    return true;
  }, [clearProviderVerification, mutate, userId]);

  return {
    providers,
    routes,
    defaultProvider,
    autoPaused: paused && isConfigured,
    autoPauseReason: pauseReason,
    resumeAuto: () => setAutoPaused(false),
    outdatedProviders,
    enabledProviders,
    isConfigured,
    isVerified,
    verifiedProviders: new Set(enabledKeyProviders
      .filter((provider) => statuses[provider.id]?.status === 'enabled')
      .map((provider) => provider.id)),
    verificationStatus,
    verificationLoading,
    verifyEnabledProviders,
    invalidateVerification,
    loading,
    error,
    refresh,
    setEnabled: setEnabledHandler,
    setKey: setKeyHandler,
    removeKey: removeKeyHandler,
    refreshInventory: refreshInventoryHandler,
    setDefault: async (provider) => userId ? Boolean(await mutate(() => setDefaultProvider(provider, userId))) : false,
    validateKey: validateKeyHandler,
  };
}
