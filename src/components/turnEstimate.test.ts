import { describe, expect, it } from 'vitest';
import { servingRouteFixture } from '../../tests/helpers/serving-route-fixtures';
import { calculatePreFlightCost } from '../../supabase/functions/router/cost_engine';
import { estimateIdentifierCost, estimateComparisonCost } from './turnEstimate';

describe('pricing the chosen serving route', () => {
  const basic = servingRouteFixture();
  const other = servingRouteFixture('openrouter', basic.upstreamId);
  other.tariff = { ...other.tariff, inputPerMillion: 7.9, cachedWritePerMillion: 17.75,
    reasoningPerMillion: 80, requestUsd: 0.00003, expiresAt: '2081-01-01T00:00:00.000Z' };
  const context = 'user: Is the attachment legible?';

  it('agrees with the router projection, including cache, reasoning, request fees and microdollar rounding', () => {
    for (const images of [0, 1, 4]) {
      const estimate = estimateIdentifierCost(other.id, context, images, [other, basic]);
      const server = calculatePreFlightCost('deepseek-v4-flash', context, images, 0, other.tariff);
      expect(estimate.hasUnknownRate).toBe(false);
      if (!images) expect(estimate.estimatedUsd).toBe(0.005292);
      expect(estimate.estimatedUsd).toBe(server.estimatedUsd);
      expect(estimate.minimumUsd).toBe(server.estimatedUsd);
      expect(estimate.expiresAt).toBe(Date.parse(other.tariff.expiresAt!));
    }
  });

  it('needs an exact route for manual picks and both current prices for compare', () => {
    expect(estimateIdentifierCost(basic.canonicalId, context, 0, [basic, other]).hasUnknownRate).toBe(true);
    const one = estimateIdentifierCost(basic.id, context, 0, [basic, other]);
    const two = estimateIdentifierCost(other.id, context, 0, [basic, other]);
    const auto = estimateIdentifierCost(null, context, 0, [basic, other]);
    expect(auto.minimumUsd).toBe(one.estimatedUsd);
    expect(auto.estimatedUsd).toBe(two.estimatedUsd);
    const compare = (id: string) => estimateComparisonCost(basic.id, id, context, 0, [basic, other]);
    expect(compare(other.id).estimatedUsd).toBeCloseTo(one.estimatedUsd + two.estimatedUsd, 10);
    expect(compare(other.id).expiresAt).toBe(two.expiresAt);
    expect(compare('missing').hasUnknownRate).toBe(true);
    expect(compare(basic.id).hasUnknownRate).toBe(true);
  });

  it('withholds admission when price, funding or capabilities cannot be established', () => {
    const expired = { ...basic.tariff, expiresAt: '2020-01-01T00:00:00Z' };
    for (const route of [
      { ...basic, tariff: expired },
      { ...basic, tariff: { ...basic.tariff, source: '' } },
      { ...basic, tariff: { ...basic.tariff, requestUsd: -1 } },
      { ...basic, tariff: { ...basic.tariff, reasoningPerMillion: NaN } },
      { ...basic, tariff: { ...basic.tariff, billing: 'prepaid_credits' as const } },
      { ...basic, maxOutputTokens: 100 },
      { ...basic, contextWindow: 1800 },
      { ...basic, supportsImages: false },
    ]) {
      expect(estimateIdentifierCost(route.id, context, 1, [route, other]).hasUnknownRate).toBe(true);
      expect(estimateComparisonCost(route.id, other.id, context, 1, [route, other]).hasUnknownRate).toBe(true);
    }
  });
});
