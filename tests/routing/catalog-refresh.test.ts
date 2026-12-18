import { describe, expect, it } from 'vitest';
import { MODEL_TARIFF, assertPricingCurrent, isPriceExpired } from '../../supabase/functions/_shared/model_tariff.ts';
import { MODEL_BENCHMARKS } from '../../supabase/functions/_shared/model_benchmarks.ts';
import { getCatalogEntry, MODEL_ORDER } from '../../src/modelCatalog';
import { getPricingForModel as client } from '../../src/pricingRegistry';
import { getPricingForModel as server } from '../../supabase/functions/router/pricing_registry.ts';

import { MODEL_REGISTRY, normalizeModelOverride } from '../../supabase/functions/router/router_logic.ts';
import { CURATED_OPENCODE_REGISTRY } from '../../supabase/functions/router/models_hub.ts';

const audit = new Date('2026-12-17T12:00:00Z');

describe('inventory display and standard published rate cards', () => {
  it.each([
    ['gpt-6.3-astra', 'openai', 8, 40],
    ['gpt-6.2-sol', 'openai', 2, 10],
    ['gpt-6.1-terra', 'openai', 1, 5],
    ['claude-fable-5-2', 'anthropic', 8, 40],
    ['gemini-4-carbon', 'google', 4, 20],
    ['gemini-4-neon', 'google', 3, 15],
    ['gemini-4-hydrogen', 'google', 1.5, 7.5],
  ] as const)('publishes %s without borrowing an old benchmark score', (id, provider, input, output) => {
    expect(MODEL_ORDER.filter(key => key === id)).toHaveLength(1);
    expect(getCatalogEntry(id).provider).toBe(provider);
    expect(MODEL_BENCHMARKS[id]).toBeUndefined();
    expect(MODEL_REGISTRY[id]).toBeUndefined();
    expect(CURATED_OPENCODE_REGISTRY[id]).toBeUndefined();
    expect(normalizeModelOverride(id)).toBeUndefined();
    expect(normalizeModelOverride(provider + ':' + id)).toBeUndefined();
    expect(() => assertPricingCurrent(id, audit)).not.toThrow();
    for (const get of [client, server]) {
      expect(get(id, audit)).toMatchObject({
        inputRatePer1M: input, outputRatePer1M: output, isEstimated: false, sourceRef: provider + '-pricing',
      });
    }
    expect(() => assertPricingCurrent(id, new Date('2027-02-17T12:00:00Z'))).toThrow();
  });
  it('distinguishes longer-context and extended-write costs', () => {
    for (const id of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']) {
      const p = MODEL_TARIFF[id]!;
      expect(p.longContextThreshold).toBe(272000);
      expect(p.longContextOutputRatePer1M).toBe(Number(p.outputRatePer1M) * 2);
      expect(p.extendedCachedWriteRatePer1M).toBe(Number(p.cachedWriteRatePer1M) * 2);
      expect(p.longContextExtendedCachedWriteRatePer1M).toBe(Number(p.extendedCachedWriteRatePer1M) * 2);
    }
  });
  it('expires Gemini 4 ahead of its cache pricing transition', () => {
    for (const id of ['gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen']) {
      expect(isPriceExpired(MODEL_TARIFF[id], new Date('2027-01-11T23:59:59Z'))).toBe(false);
      expect(isPriceExpired(MODEL_TARIFF[id], new Date('2027-01-12T00:00:00Z'))).toBe(true);
    }
  });
  it('keeps old selections independent and denies unrecognized future IDs', () => {
    expect(getCatalogEntry('gpt-6.1-sol').name).toBe('GPT-6.1 Sol');
    expect(getCatalogEntry('gemini-3.8-flash').name).toBe('Gemini 3.8 Flash');
    expect(normalizeModelOverride('openai:gpt-6-luna')).toBe('gpt-6-luna');
    expect(normalizeModelOverride('google:gemini-3.8-flash')).toBe('gemini-3.8-flash');
    expect(() => assertPricingCurrent('mimo-2.6-flash', audit)).toThrow();
    expect(() => assertPricingCurrent('gemini-4-argon', audit)).toThrow();
    expect(() => assertPricingCurrent('gpt-6.4-astra', audit)).toThrow();
  });
});
