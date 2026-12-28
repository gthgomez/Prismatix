import { isProviderId, type ProviderId } from './providerRegistry';
import { hasSafeRouteMetadata } from '../supabase/functions/_shared/eligible_route';
import { INVENTORY_FRESHNESS_MS, type ServingRoute } from '../supabase/functions/_shared/serving_routes';
import type { ProviderSettingsPayload, ProviderState } from './types';

export { hasCurrentPricing } from '../supabase/functions/_shared/eligible_route';

export function inventoryExpired(provider: ProviderState, now = Date.now()) {
  if (!provider.lastSuccessfulRefresh) return provider.hasKey && (provider.userEnabled ?? provider.enabled);
  const age = now - Date.parse(provider.lastSuccessfulRefresh);
  return !(age >= 0 && age <= INVENTORY_FRESHNESS_MS);
}

// Enabled inventory from the current account is necessary, but the latest
// credential check can revoke it. Never promote a catalog entry to a route.
export function connectionEnabled(provider: ProviderState, now = Date.now()): boolean {
  return provider.id !== 'brave' && provider.hasKey && provider.enabled && provider.userEnabled !== false
    && (!provider.status || provider.status === 'enabled')
    && provider.inventoryStatus === 'verified'
    && provider.qualifiedModelCount !== 0 && !inventoryExpired(provider, now);
}

export function eligibleRoutes(payload: ProviderSettingsPayload, now = Date.now()): ServingRoute[] {
  const enabled = new Set<ProviderId>(payload.providers.filter((provider) => connectionEnabled(provider, now)).map((p) => p.id));
  return payload.routes.filter((route) => route && enabled.has(route.provider) && isProviderId(route.provider)
    && hasSafeRouteMetadata(route, route.provider, now));
}

export function verifiedInventory(payload: ProviderSettingsPayload, id: ProviderId): boolean {
  const provider = payload.providers.find((item) => item.id === id);
  return Boolean(provider && provider.inventoryStatus === 'verified' && (provider.qualifiedModelCount ?? 0) > 0
    && eligibleRoutes(payload).some((route) => route.provider === id));
}

// Expiry must also invalidate a picker that stays open while the tab is idle.
export function nextExpiry(payload: ProviderSettingsPayload, now = Date.now()): number | undefined {
  const deadlines = [
    ...payload.providers.map((p) => Date.parse(p.lastSuccessfulRefresh ?? '') + INVENTORY_FRESHNESS_MS + 1),
    ...payload.routes.map((r) => Date.parse(r?.tariff?.expiresAt ?? '')),
  ].filter((time) => time > now);
  return deadlines.length ? Math.min(...deadlines) : undefined;
}
