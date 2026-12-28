import { supportsInferenceProtocol } from './provider_endpoint.ts';
import {
  isCurrentRouteTariff, isTextEmbeddingRoute, servingRouteId,
  type InferenceProviderId, type ServingRoute,
} from './serving_routes.ts';

// Match the actual funding contract used by discovery, even for older cached
// inventories. A route name alone cannot establish how a request will be billed.
export function hasCurrentPricing(route: ServingRoute, now = Date.now()): boolean {
  const tariff = route.tariff;
  if (!isCurrentRouteTariff(tariff, now)) return false;
  const billing = route.provider === 'opencode_go' ? 'subscription_allowance'
    : route.provider === 'openrouter' || route.provider === 'opencode' ? 'prepaid_credits'
    : 'pay_as_you_go';
  return tariff.billing === billing &&
    [tariff.inputPerMillion, tariff.outputPerMillion, tariff.cachedReadPerMillion ?? 0,
      tariff.cachedWritePerMillion ?? 0, tariff.reasoningPerMillion ?? 0, tariff.requestUsd ?? 0]
      .every((rate) => Number.isFinite(rate) && rate >= 0);
}

export function hasSafeRouteMetadata(route: ServingRoute, provider: InferenceProviderId, now = Date.now()): boolean {
  return Boolean(route && route.provider === provider && typeof route.upstreamId === 'string'
    && /^[A-Za-z0-9._:/-]{1,250}$/.test(route.upstreamId)
    && route.id === servingRouteId(provider, route.upstreamId)
    && supportsInferenceProtocol(provider, route.protocol)
    && typeof route.canonicalId === 'string' && route.canonicalId.trim().length > 0 && route.canonicalId.length <= 250
    && !isTextEmbeddingRoute(route)
    && Number.isSafeInteger(route.contextWindow) && route.contextWindow > 64
    && Number.isSafeInteger(route.maxOutputTokens) && route.maxOutputTokens >= 64
    && typeof route.supportsImages === 'boolean' && typeof route.supportsTools === 'boolean'
    && typeof route.supportsReasoning === 'boolean'
    && hasCurrentPricing(route, now));
}
