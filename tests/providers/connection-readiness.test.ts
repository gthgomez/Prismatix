import { afterAll, describe, expect, it, vi } from 'vitest';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures';
import { eligibleRoutes, hasCurrentPricing, nextExpiry, verifiedInventory } from '../../src/providerEligibility';
import { providerIssueTitle, providerNeedingRepair } from '../../src/components/providerRecovery';
import { routeRates } from '../../src/components/accountRouteDisplay';
import { buildRouteExplanationRows } from '../../src/modelDisplay';
import type { ProviderSettingsPayload } from '../../src/types';
import { INVENTORY_FRESHNESS_MS } from '../../supabase/functions/_shared/serving_routes';
import { selectAuthorizedRoute } from '../../supabase/functions/router/authorized_routing';

vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => undefined });
const { buildProviderStates } = await import('../../supabase/functions/provider-settings/index');
afterAll(() => vi.unstubAllGlobals());

const direct = servingRouteFixture('openai');
const other = servingRouteFixture('openrouter', 'openai/gpt-6.2-sol');
other.canonicalId = direct.canonicalId;
other.tariff.billing = 'prepaid_credits';
const routing = {
  params: { userQuery: 'hello', currentSessionTokens: 0, platform: 'mobile' as const, history: [] },
  contextText: 'user: hello', imageCount: 0, additionalPromptTokens: 0, maximumCostUsd: 0.1,
};

function inventory() {
  return buildProviderStates({
    default_provider: 'openrouter', providers: [providerRow(direct), providerRow(other)],
  }, () => undefined) as ProviderSettingsPayload;
}

describe('connection eligibility from the server state to route admission', () => {
  it('keeps a rejected connection out of Auto even when a stale catalog and switch are present', () => {
    const state = inventory();
    const bad = state.providers.find(provider => provider.id === 'openai')!;
    Object.assign(bad, { status: 'invalid_revoked', qualifiedModelCount: 31, userEnabled: true });
    const routes = eligibleRoutes(state);
    expect(routes.map(route => route.id)).toEqual([other.id]);
    expect(verifiedInventory(state, 'openai')).toBe(false);
    expect(verifiedInventory(state, 'openrouter')).toBe(true);
    expect(selectAuthorizedRoute(routes, routing)).toMatchObject({ ok: true, decision: { servingRoute: other } });
    expect(selectAuthorizedRoute(routes, { ...routing, manual: direct.id })).toMatchObject({ ok: false, code: 'route_unavailable' });
  });

  it('selects the rejected chat account ahead of disabled and search-only connections', () => {
    const state = inventory();
    const openai = state.providers.find(provider => provider.id === 'openai')!;
    const brave = state.providers.find(provider => provider.id === 'brave')!;
    const disabled = { ...state.providers.find(provider => provider.id === 'openrouter')!, userEnabled: false };
    Object.assign(brave, { hasKey: true, status: 'invalid_revoked' });
    Object.assign(openai, { inventoryStatus: 'invalid_revoked' });
    expect(providerNeedingRepair([brave])).toBeUndefined();
    expect(providerNeedingRepair([brave, disabled, openai])).toBe(openai);
    expect(providerIssueTitle(openai)).toBe('OpenAI rejected this saved key');
    expect(providerIssueTitle(disabled)).toBe('OpenRouter is saved but turned off');
    expect(providerIssueTitle({ ...disabled, enabled: false, userEnabled: true, qualifiedModelCount: 0 })).toBe('OpenRouter has no ready models');
  });

  it('agrees with server revocation even when the last successful inventory still contains a model', () => {
    const row = providerRow(direct);
    const state = buildProviderStates({ providers: [{ ...row, inventory: { ...row.inventory, status: 'invalid_revoked' } }] }, () => undefined);
    expect(state.routes).toEqual([]);
    const provider = state.providers.find(item => item.id === 'openai')!;
    expect(provider).toMatchObject({ hasKey: true, userEnabled: true, enabled: false, availableModelCount: 1, qualifiedModelCount: 0 });
    expect(provider.lastSuccessfulRefresh).toBe(row.inventory.discoveredAt);
  });

  it('expires tariff and account inventory independently while a picker stays open', () => {
    const state = inventory();
    const time = Date.now();
    const priced = { ...direct, tariff: { ...direct.tariff, expiresAt: new Date(time + 300).toISOString() } };
    state.routes = [priced, other];
    expect(nextExpiry(state, time)).toBe(time + 300);
    expect(eligibleRoutes(state, time)).toHaveLength(2);
    expect(eligibleRoutes(state, time + 300)).toEqual([other]);
    expect(eligibleRoutes(state, time + INVENTORY_FRESHNESS_MS + 1)).toEqual([]);
  });

  it('rejects stale policy, malformed amounts, mismatched funding and route IDs, and catalog-only entries', () => {
    const state = inventory();
    const go = servingRouteFixture('opencode_go');
    const zen = servingRouteFixture('opencode');
    go.tariff.billing = 'pay_as_you_go';
    zen.tariff.billing = 'pay_as_you_go';
    expect(hasCurrentPricing(go)).toBe(false);
    expect(hasCurrentPricing(zen)).toBe(false);
    const bad = [NaN, -1, Infinity].map(rate => ({ ...direct, tariff: { ...direct.tariff, requestUsd: rate } }));
    const stale = { ...direct, tariff: { ...direct.tariff, expiresAt: '2000-01-01T00:00:00Z' } };
    const wrongId = { ...other, id: direct.id };
    state.routes = [...bad, stale, wrongId, { ...direct, contextWindow: 0 }, servingRouteFixture('google'),
      { ...direct, tariff: { ...direct.tariff, billing: 'subscription_allowance' } }];
    expect(eligibleRoutes(state)).toEqual([]);
    expect(routeRates(stale)).toBe('Pricing unavailable. Refresh models.');
  });

  it('reports actual provider identity independently from the legacy gateway field and recorded fallback', () => {
    for (const [provider, gateway] of [['openai', 'OpenAI'], ['openrouter', 'OpenRouter gateway'], ['opencode_go', 'OpenCode Go']] as const) {
      const { rows } = buildRouteExplanationRows({ provider, routeInfo: {
        gateway: 'direct_fallback', modelTier: 'gpt-6.2-sol', selection: 'auto', reason: 'Verified account fixture', fallbackUsed: false,
      } });
      expect(rows.find(row => row.label === 'Gateway')?.value).toBe(gateway);
      expect(rows.find(row => row.label === 'Fallback')?.value).toMatch(/^No/);
    }
  });
});
