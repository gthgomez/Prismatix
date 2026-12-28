import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import type { ModelPickerPreferences } from '../hooks/useModelPickerPreferences';
import { openRouterModelId, PROVIDER_PLUGINS } from '../providerRegistry';
import type { RouterModel } from '../types';
import { getCatalogEntry, isKnownModel } from '../modelCatalog';
import { hasCurrentPricing } from '../providerEligibility';
import { routeFunding } from './providerFunding';

const matchesModel = (route: ServingRoute, model: RouterModel) =>
  route.canonicalId === model || route.upstreamId === model ||
  (route.provider === 'openrouter' && route.upstreamId === openRouterModelId(model));

// Model preferences affect discovery only. Never synthesize a route or change
// the exact ID sent to the router. Explicit search includes hidden models.
export function filterAccountRoutes(
  routes: ServingRoute[],
  search: string,
  hiddenModels: ModelPickerPreferences['hiddenModels'],
) {
  const query = search.trim().toLowerCase();
  return routes.filter((route) => {
    if (!hasCurrentPricing(route)) return false;
    if (!query) return !hiddenModels.some((model) => matchesModel(route, model));
    const capabilities = [
      route.supportsImages && 'images vision',
      route.supportsTools && 'tools',
      route.supportsReasoning && 'reasoning',
    ].filter(Boolean);
    const alias = isKnownModel(route.canonicalId) ? getCatalogEntry(route.canonicalId) : undefined;
    return [route.name, route.developer, route.id, route.canonicalId, route.protocol,
      alias?.shortName, alias?.name, routeFunding(route),
      PROVIDER_PLUGINS[route.provider].label, ...capabilities].join(' ').toLowerCase().includes(query);
  });
}

export function isPinnedRoute(route: ServingRoute, favorites: RouterModel[]) {
  return favorites.some((model) => matchesModel(route, model));
}

export function routeIdentity(route: ServingRoute): string {
  const canonical = route.upstreamId === route.canonicalId ? '' : ` · Canonical ID ${route.canonicalId}`;
  return `${route.id}${canonical} · ${route.protocol}`;
}

export function routeRates(route: ServingRoute): string {
  if (!hasCurrentPricing(route)) return 'Pricing unavailable. Refresh models.';
  const { tariff } = route;
  const perRequest = tariff.requestUsd ? ` · $${tariff.requestUsd} per request` : '';
  return `${routeFunding(route)} · $${tariff.inputPerMillion} input · $${tariff.outputPerMillion} output per 1M tokens${perRequest}`;
}
