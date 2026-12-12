import { afterEach, expect, it } from 'vitest';
import { getPricingForModel as frontendPricing } from '../../src/pricingRegistry';
import { configureOpenCodePricing, getModelPricing } from '../../supabase/functions/router/pricing_registry';

afterEach(() => configureOpenCodePricing('https://opencode.ai/zen/v1'));

const audit = new Date('2026-12-11T12:00:00Z');

it('uses Go peak rates for admission and rejects the retired DeepSeek ID', () => {
  configureOpenCodePricing('https://opencode.ai/zen/go/v1');
  expect(getModelPricing('deepseek-v4-1-flash', audit).outputRatePer1M).toBe(1.2);
  expect(getModelPricing('deepseek-v4-pro', audit).outputRatePer1M).toBe(3.96);
  expect(getModelPricing('deepseek-v4-1-flash', audit).isEstimated).toBe(true);
  expect(getModelPricing('deepseek-v4-flash', audit).isExpired).toBe(true);
});

it.each(['https://opencode.ai/zen/go/v1', 'https://opencode.ai/inference/go/v1/'])(
  'keeps paid MiMo on Go and denies a Zen quote without changing the configured plan at %s',
  (baseUrl) => {
    configureOpenCodePricing(baseUrl);
    expect(getModelPricing('mimo-2.6-flash', audit, false)).toMatchObject({
      isExpired: true, isUnknown: true, isEligibleForAutoRouting: false,
    });
    expect(getModelPricing('mimo-2.6-flash', audit)).toMatchObject({
      inputRatePer1M: 0.14, outputRatePer1M: 0.28, cachedReadRatePer1M: 0.0028,
      isEstimated: true, isEligibleForAutoRouting: false,
    });
    expect(getModelPricing('mimo-2.6-flash', new Date('2027-02-10T00:00:00Z')).isExpired).toBe(true);
  },
);

it('denies retired Zen endpoints on both sides of the pricing mirror', () => {
  configureOpenCodePricing('https://opencode.ai/zen/v1');
  for (const model of ['deepseek-v4-flash', 'deepseek-v4-flash-free', 'mimo-2.6-flash', 'mimo-v2.5-free']) {
    for (const lookup of [frontendPricing, getModelPricing]) {
      expect(lookup(model, audit)).toMatchObject({ isExpired: true, isUnknown: true, isEligibleForAutoRouting: false });
    }
  }
  expect(getModelPricing('unregistered-model').isUnknown).toBe(true);
});

it('applies published GLM, Qwen and time-limited Gemini rates', () => {
  for (const go of [false, true]) {
    expect(getModelPricing('glm-5.3-flash', audit, go)).toMatchObject({
      inputRatePer1M: 0.15, outputRatePer1M: 0.50, cachedReadRatePer1M: 0.03,
    });
    expect(getModelPricing('qwen-3.8-flash', audit, go)).toMatchObject({
      inputRatePer1M: 0.15, outputRatePer1M: 0.47, cachedReadRatePer1M: 0.016, cachedWriteRatePer1M: 0.2,
    });
  }
  expect(getModelPricing('gemini-3.7-flash', audit, false)).toMatchObject({
    inputRatePer1M: 0.75, outputRatePer1M: 3.75, cachedReadRatePer1M: 0.075,
  });
  expect(getModelPricing('gemini-3.7-flash', new Date('2027-01-01T00:00:00Z'), false).isExpired).toBe(true);
});
