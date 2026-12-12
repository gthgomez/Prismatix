import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import type { ModelPickerPreferences } from '../hooks/useModelPickerPreferences';
import { openRouterModelId, PROVIDER_PLUGINS } from '../providerRegistry';
import type { RouterModel } from '../types';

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
    if (!query) return !hiddenModels.some((model) => matchesModel(route, model));
    const capabilities = [
      route.supportsImages && 'images vision',
      route.supportsTools && 'tools',
      route.supportsReasoning && 'reasoning',
    ].filter(Boolean);
    return [route.name, route.developer, route.id, route.canonicalId, route.protocol,
      PROVIDER_PLUGINS[route.provider].label, ...capabilities].join(' ').toLowerCase().includes(query);
  });
}

export function isPinnedRoute(route: ServingRoute, favorites: RouterModel[]) {
  return favorites.some((model) => matchesModel(route, model));
}

export function routeRates({ tariff }: ServingRoute): string {
  return `$${tariff.inputPerMillion} input · $${tariff.outputPerMillion} output per 1M tokens`;
}
