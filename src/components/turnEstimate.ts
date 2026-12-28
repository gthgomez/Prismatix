import { projectRouteUsd, type ServingRoute } from '../../supabase/functions/_shared/serving_routes';
import { estimateTokenCount } from '../costEngine';
import { hasCurrentPricing } from '../providerEligibility';

/**
 * Price the actual selected route, or a range when Auto has several choices.
 * The range is for a projected reply, never a settlement or an output limit.
 * Server-side admission still owns the final query and multi-call budget.
 */
export function estimateIdentifierCost(
  model: string | null,
  contextText: string,
  imageCount: number,
  routes: readonly ServingRoute[],
) {
  const promptTokens = estimateTokenCount(contextText) + Math.max(0, imageCount) * 1600;
  const projectedOutputTokens = Math.max(64, Math.ceil(promptTokens * 0.35));
  let minimum = Infinity;
  let maximum = -Infinity;
  let expiresAt = Infinity;
  for (const route of routes) {
    if (model !== null && route.id !== model) continue;
    if (imageCount > 0 && !route.supportsImages) continue;
    if (projectedOutputTokens > route.maxOutputTokens ||
        promptTokens + projectedOutputTokens > route.contextWindow || !hasCurrentPricing(route)) continue;
    const { tariff } = route;
    const price = projectRouteUsd(tariff, promptTokens, projectedOutputTokens);
    minimum = Math.min(minimum, price);
    maximum = Math.max(maximum, price);
    if (tariff.expiresAt) expiresAt = Math.min(expiresAt, Date.parse(tariff.expiresAt));
  }
  return {
    promptTokens, projectedOutputTokens, expiresAt,
    minimumUsd: minimum,
    estimatedUsd: maximum,
    hasUnknownRate: !Number.isFinite(maximum),
  };
}

export function estimateComparisonCost(
  first: string, second: string, text: string, imageCount: number, routes: readonly ServingRoute[],
) {
  const a = estimateIdentifierCost(first, text, imageCount, routes);
  const b = estimateIdentifierCost(second, text, imageCount, routes);
  return {
    ...a,
    expiresAt: Math.min(a.expiresAt, b.expiresAt),
    estimatedUsd: a.estimatedUsd + b.estimatedUsd,
    minimumUsd: a.minimumUsd + b.minimumUsd,
    hasUnknownRate: !first || !second || first === second || a.hasUnknownRate || b.hasUnknownRate,
  };
}
