// model_tariff.ts — SINGLE SOURCE for model pricing across client and router.
// Edit rates HERE ONLY; src/pricingRegistry.ts and
// supabase/functions/router/pricing_registry.ts re-export this module. The
// pricing_freshness test guards version/date freshness, and the PX02
// X-Prismatix-Tariff release header lets the client detect deploy-time skew.
// asOfDate policy: first-party rates carry the audit date; anything else is
// isEstimated: true until verified.

export const MODEL_TARIFF_VERSION = '2026-12-17-v15' as const;

// https://opencode.ai/docs/console/models/#pricing and /inference/v1/models.
// The audit also checks availability. Retired cards retain historical rates
// only through their effectiveTo date, never a replacement model's price.
const ZEN_AUDIT = '2026-12-11';

export interface TariffEntry {
  asOfDate?: number | string | boolean;
  cachedReadRatePer1M?: number | string | boolean;
  /** Longer cache lifetime (12h OpenAI or 1h Anthropic). */
  extendedCachedWriteRatePer1M?: number;
  longContextExtendedCachedWriteRatePer1M?: number;
  cachedWriteRatePer1M?: number | string | boolean;
  /** ISO `YYYY-MM-DD` from which this rate is authoritative (optional). */
  effectiveFrom?: string;
  /**
   * ISO `YYYY-MM-DD`, INCLUSIVE: the last UTC day on which this rate may be
   * billed. Billing is allowed for the whole of that UTC day; the rate expires
   * at 00:00:00Z of the following day (optional).
   */
  effectiveTo?: string;
  inputRatePer1M?: number | string | boolean;
  isEligibleForAutoRouting?: number | string | boolean;
  isEstimated?: number | string | boolean;
  longContextCachedReadRatePer1M?: number | string | boolean;
  longContextCachedWriteRatePer1M?: number | string | boolean;
  longContextInputRatePer1M?: number | string | boolean;
  longContextOutputRatePer1M?: number | string | boolean;
  longContextThreshold?: number | string | boolean;
  offPeakCachedReadRatePer1M?: number | string | boolean;
  offPeakInputRatePer1M?: number | string | boolean;
  offPeakOutputRatePer1M?: number | string | boolean;
  outputRatePer1M?: number | string | boolean;
  reasoningRatePer1M?: number | string | boolean;
  sourceRef?: number | string | boolean;
}

export const MODEL_TARIFF: Record<string, TariffEntry> = {
  // Standard direct provider cards. Reseller inventory owns its prices.
  // https://developers.openai.com/api/docs/pricing
  'gpt-6.3-astra': {
    inputRatePer1M: 8, outputRatePer1M: 40,
    cachedReadRatePer1M: 0.4, cachedWriteRatePer1M: 10.0, extendedCachedWriteRatePer1M: 20.0,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 16, longContextOutputRatePer1M: 80,
    longContextCachedReadRatePer1M: 0.8, longContextCachedWriteRatePer1M: 20.0,
    longContextExtendedCachedWriteRatePer1M: 40,
    asOfDate: '2026-12-17', sourceRef: 'openai-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gpt-6.2-sol': {
    inputRatePer1M: 2, outputRatePer1M: 10,
    cachedReadRatePer1M: 0.1, cachedWriteRatePer1M: 2.5, extendedCachedWriteRatePer1M: 5.0,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 4, longContextOutputRatePer1M: 20,
    longContextCachedReadRatePer1M: 0.2, longContextCachedWriteRatePer1M: 5.0,
    longContextExtendedCachedWriteRatePer1M: 10,
    asOfDate: '2026-12-17', sourceRef: 'openai-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gpt-6.1-terra': {
    inputRatePer1M: 1, outputRatePer1M: 5,
    cachedReadRatePer1M: 0.05, cachedWriteRatePer1M: 1.25, extendedCachedWriteRatePer1M: 2.5,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 2, longContextOutputRatePer1M: 10,
    longContextCachedReadRatePer1M: 0.1, longContextCachedWriteRatePer1M: 2.5,
    longContextExtendedCachedWriteRatePer1M: 5,
    asOfDate: '2026-12-17', sourceRef: 'openai-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gpt-6-luna': {
    inputRatePer1M: 0.1, outputRatePer1M: 0.5,
    cachedReadRatePer1M: 0.01, cachedWriteRatePer1M: 0.125, extendedCachedWriteRatePer1M: 0.25,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 0.2, longContextOutputRatePer1M: 1.0,
    longContextCachedReadRatePer1M: 0.02, longContextCachedWriteRatePer1M: 0.25,
    longContextExtendedCachedWriteRatePer1M: 0.5,
    asOfDate: '2026-12-17', sourceRef: 'openai-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  // https://platform.claude.com/docs/en/about-claude/pricing
  'claude-fable-5-2': {
    inputRatePer1M: 8, outputRatePer1M: 40,
    cachedReadRatePer1M: 0.2, cachedWriteRatePer1M: 10.0, extendedCachedWriteRatePer1M: 16,
    asOfDate: '2026-12-17', sourceRef: 'anthropic-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'claude-opus-5-5': {
    inputRatePer1M: 4, outputRatePer1M: 20,
    cachedReadRatePer1M: 0.2, cachedWriteRatePer1M: 5.0, extendedCachedWriteRatePer1M: 8,
    asOfDate: '2026-12-17', sourceRef: 'anthropic-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'claude-sonnet-5-5': {
    inputRatePer1M: 2, outputRatePer1M: 10,
    cachedReadRatePer1M: 0.1, cachedWriteRatePer1M: 2.5, extendedCachedWriteRatePer1M: 4,
    asOfDate: '2026-12-17', sourceRef: 'anthropic-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'claude-haiku-5-5': {
    inputRatePer1M: 0.1, outputRatePer1M: 0.5,
    cachedReadRatePer1M: 0.01, cachedWriteRatePer1M: 0.125, extendedCachedWriteRatePer1M: 0.2,
    longContextThreshold: 100000,
    longContextInputRatePer1M: 0.5, longContextOutputRatePer1M: 2.5,
    longContextCachedReadRatePer1M: 0.05, longContextCachedWriteRatePer1M: 0.625,
    longContextExtendedCachedWriteRatePer1M: 1,
    asOfDate: '2026-12-17', sourceRef: 'anthropic-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  // https://ai.google.dev/gemini-api/docs/pricing
  'gemini-4-hydrogen': {
    inputRatePer1M: 1.5, outputRatePer1M: 7.5,
    cachedReadRatePer1M: 0.075,
    effectiveTo: '2027-01-11', // Cache write pricing changes on January 12.
    asOfDate: '2026-12-17', sourceRef: 'google-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gemini-4-neon': {
    inputRatePer1M: 3, outputRatePer1M: 15,
    cachedReadRatePer1M: 0.15,
    effectiveTo: '2027-01-11', // Cache write pricing changes on January 12.
    asOfDate: '2026-12-17', sourceRef: 'google-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gemini-4-carbon': {
    inputRatePer1M: 4, outputRatePer1M: 20,
    cachedReadRatePer1M: 0.2,
    effectiveTo: '2027-01-11', // Cache write pricing changes on January 12.
    asOfDate: '2026-12-17', sourceRef: 'google-pricing',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gpt-6-astra': {
    inputRatePer1M: 10, outputRatePer1M: 50,
    cachedReadRatePer1M: 1, cachedWriteRatePer1M: 12.5,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 20, longContextOutputRatePer1M: 75,
    longContextCachedReadRatePer1M: 2, longContextCachedWriteRatePer1M: 25,
    asOfDate: '2026-10-10', sourceRef: 'https://openrouter.ai/openai/gpt-6-astra',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'gpt-6.1-sol': {
    inputRatePer1M: 2, outputRatePer1M: 10,
    cachedReadRatePer1M: 0.1, cachedWriteRatePer1M: 2.5,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 4, longContextOutputRatePer1M: 15,
    longContextCachedReadRatePer1M: 0.2, longContextCachedWriteRatePer1M: 5,
    asOfDate: '2026-10-10', sourceRef: 'https://openrouter.ai/openai/gpt-6.1-sol',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'grok-4.7': {
    inputRatePer1M: 2, outputRatePer1M: 6, cachedReadRatePer1M: 0.5,
    longContextThreshold: 200000,
    longContextInputRatePer1M: 4, longContextOutputRatePer1M: 12,
    longContextCachedReadRatePer1M: 1,
    asOfDate: '2026-12-17', sourceRef: 'https://opencode.ai/docs/console/models',
    isEstimated: false, isEligibleForAutoRouting: true,
  },
  'claude-3-5-haiku': {
    inputRatePer1M: 0.8,
    outputRatePer1M: 4.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'claude-3-5-sonnet': {
    inputRatePer1M: 3.0,
    outputRatePer1M: 15.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'claude-3-opus': {
    inputRatePer1M: 15.0,
    outputRatePer1M: 75.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'claude-haiku-4-5': {
    inputRatePer1M: 1.0,
    outputRatePer1M: 5.0,
    cachedReadRatePer1M: 0.1,
    cachedWriteRatePer1M: 1.25,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'claude-opus-5': {
    inputRatePer1M: 5.0,
    outputRatePer1M: 25.0,
    cachedReadRatePer1M: 0.5,
    cachedWriteRatePer1M: 6.25,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'claude-sonnet-5': {
    inputRatePer1M: 2.0,
    outputRatePer1M: 10.0,
    cachedReadRatePer1M: 0.2,
    cachedWriteRatePer1M: 2.5,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'deepseek-r1': {
    inputRatePer1M: 0.55,
    outputRatePer1M: 2.19,
    asOfDate: '2026-04-13',
    sourceRef: 'deepinfra-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // DeepSeek first-party rates verified 2026-12-17 against
  // https://api-docs.deepseek.com/quick_start/pricing/ (peak = input cache-miss
  // / output; cache-hit input billed at cachedReadRatePer1M). Off-peak is half
  // of peak; the peak window is 01:00-04:00 and 06:00-10:00 UTC Mon-Fri
  // (weekends and CN public holidays are off-peak — see isDeepSeekOffPeak).
  'deepseek-v4-1-flash': {
    inputRatePer1M: 0.30,
    outputRatePer1M: 1.20,
    cachedReadRatePer1M: 0.006,
    offPeakInputRatePer1M: 0.15,
    offPeakOutputRatePer1M: 0.60,
    offPeakCachedReadRatePer1M: 0.003,
    asOfDate: '2026-12-17',
    sourceRef: 'deepseek-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'glm-5.3-flash': {
    inputRatePer1M: 0.15,
    outputRatePer1M: 0.50,
    cachedReadRatePer1M: 0.03,
    asOfDate: '2026-12-17',
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'qwen-3.8-flash': {
    inputRatePer1M: 0.15,
    outputRatePer1M: 0.47,
    cachedReadRatePer1M: 0.016,
    cachedWriteRatePer1M: 0.20,
    asOfDate: '2026-12-17',
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // Paid MiMo is listed only on Go. End Zen coverage on the last
  // verified day. The similarly named free endpoint is a different route.
  'mimo-2.6-flash': {
    effectiveTo: '2026-10-10',
    inputRatePer1M: 0.15,
    outputRatePer1M: 0.60,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // Zen reseller rate card for the V4 Flash tier; conservative routing ceiling
  // (first-party DeepSeek pricing is lower — see deepseek-v4-1-flash).
  'deepseek-v4-flash': {
    effectiveTo: '2026-10-25', // Zen deprecated this ID on 2026-10-26.
    inputRatePer1M: 0.44,
    outputRatePer1M: 1.32,
    cachedReadRatePer1M: 0.014,
    offPeakInputRatePer1M: 0.22,
    offPeakOutputRatePer1M: 0.66,
    offPeakCachedReadRatePer1M: 0.007,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'deepseek-v4-flash-free': {
    effectiveTo: '2026-10-15', // Unlisted. Limit coverage to the last verified day.
    inputRatePer1M: 0.0,
    outputRatePer1M: 0.0,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-free',
    isEstimated: false,
    isEligibleForAutoRouting: false,
  },
  'deepseek-v4-pro': {
    inputRatePer1M: 1.32,
    outputRatePer1M: 3.96,
    cachedReadRatePer1M: 0.044,
    offPeakInputRatePer1M: 0.66,
    offPeakOutputRatePer1M: 1.98,
    offPeakCachedReadRatePer1M: 0.022,
    asOfDate: '2026-12-17',
    sourceRef: 'deepseek-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gemini-2.0-flash': {
    inputRatePer1M: 0.1,
    outputRatePer1M: 0.4,
    asOfDate: '2026-04-13',
    sourceRef: 'google-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gemini-2.5-flash': {
    inputRatePer1M: 0.075,
    outputRatePer1M: 0.3,
    asOfDate: '2026-04-13',
    sourceRef: 'google-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gemini-2.5-pro': {
    inputRatePer1M: 1.25,
    outputRatePer1M: 5.0,
    asOfDate: '2026-04-13',
    sourceRef: 'google-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gemini-3-flash': {
    inputRatePer1M: 0.075,
    outputRatePer1M: 0.3,
    asOfDate: '2026-04-13',
    sourceRef: 'google-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gemini-3.1-pro': {
    inputRatePer1M: 1.25,
    outputRatePer1M: 5.0,
    asOfDate: '2026-04-13',
    sourceRef: 'google-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // Native global rate and promotion end match Zen. See
  // https://cloud.google.com/model-garden/pricing (Gemini 3.7 Flash).
  'gemini-3.7-flash': {
    inputRatePer1M: 0.75,
    outputRatePer1M: 3.75,
    cachedReadRatePer1M: 0.075,
    effectiveTo: '2026-12-31', // Published 50% promotion.
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // Gemini 3.8 Flash: intro rates effective through 2026-12-31; scheduled to
  // double on 2027-01-01 — re-verify before that date. The effectiveTo bound
  // makes the expiry fail closed: after it, pricing is unknown and Auto will
  // not send this model until a verified human refresh.
  'gemini-3.8-flash': {
    inputRatePer1M: 0.75,
    outputRatePer1M: 3.75,
    cachedReadRatePer1M: 0.075,
    asOfDate: '2026-10-06',
    effectiveFrom: '2026-10-06',
    effectiveTo: '2026-12-31',
    sourceRef: 'google-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gpt-4o': {
    inputRatePer1M: 2.5,
    outputRatePer1M: 10.0,
    asOfDate: '2026-04-13',
    sourceRef: 'openai-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gpt-4o-mini': {
    inputRatePer1M: 0.15,
    outputRatePer1M: 0.6,
    asOfDate: '2026-04-13',
    sourceRef: 'openai-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gpt-5.6-luna': {
    inputRatePer1M: 0.2,
    outputRatePer1M: 1.2,
    cachedReadRatePer1M: 0.02,
    cachedWriteRatePer1M: 0.25,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 0.4,
    longContextOutputRatePer1M: 1.8,
    longContextCachedReadRatePer1M: 0.04,
    longContextCachedWriteRatePer1M: 0.5,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  // Native OpenAI standard and long-context tiers also match Zen.
  // https://developers.openai.com/api/docs/pricing/ (GPT-5.6 Sol).
  'gpt-5.6-sol': {
    inputRatePer1M: 4.0,
    outputRatePer1M: 20.0,
    cachedReadRatePer1M: 0.4,
    cachedWriteRatePer1M: 5.0,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 8.0,
    longContextOutputRatePer1M: 30.0,
    longContextCachedReadRatePer1M: 0.8,
    longContextCachedWriteRatePer1M: 10.0,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gpt-5.6-terra': {
    inputRatePer1M: 2.0,
    outputRatePer1M: 12.0,
    cachedReadRatePer1M: 0.2,
    cachedWriteRatePer1M: 2.5,
    longContextThreshold: 272000,
    longContextInputRatePer1M: 4.0,
    longContextOutputRatePer1M: 18.0,
    longContextCachedReadRatePer1M: 0.4,
    longContextCachedWriteRatePer1M: 5.0,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'gpt-6-sol': {
    inputRatePer1M: 2.0,
    outputRatePer1M: 10.0,
    cachedReadRatePer1M: 0.2,
    cachedWriteRatePer1M: 2.5,
    asOfDate: '2026-10-06',
    sourceRef: 'openai-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'grok-4.6': {
    inputRatePer1M: 2.0,
    outputRatePer1M: 6.0,
    cachedReadRatePer1M: 0.5,
    longContextThreshold: 200000,
    longContextInputRatePer1M: 4.0,
    longContextOutputRatePer1M: 12.0,
    longContextCachedReadRatePer1M: 1.0,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-official',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'haiku-4.5': {
    inputRatePer1M: 0.8,
    outputRatePer1M: 4.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'mimo-v2.5-free': {
    effectiveTo: '2026-10-15', // Unlisted. Limit coverage to the last verified day.
    inputRatePer1M: 0.0,
    outputRatePer1M: 0.0,
    asOfDate: ZEN_AUDIT,
    sourceRef: 'opencode-zen-free',
    isEstimated: false,
    isEligibleForAutoRouting: false,
  },
  'o3-mini': {
    inputRatePer1M: 1.1,
    outputRatePer1M: 4.4,
    reasoningRatePer1M: 4.4,
    asOfDate: '2026-04-13',
    sourceRef: 'openai-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'opus-4.6': {
    inputRatePer1M: 15.0,
    outputRatePer1M: 75.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
  'sonnet-4.6': {
    inputRatePer1M: 3.0,
    outputRatePer1M: 15.0,
    asOfDate: '2026-04-13',
    sourceRef: 'anthropic-pricing',
    isEstimated: false,
    isEligibleForAutoRouting: true,
  },
};

// ---------------------------------------------------------------------------
// Effective-interval expiry (PX04)
//
// A rate is only billable while its effective interval is open. Anything that
// cannot be proven current must fail CLOSED: an expired or malformed
// `effectiveTo` is treated as expired, and callers must never see a live rate
// for it. This is the server authority; the client mirror re-exports it.
// ---------------------------------------------------------------------------

/** Typed failure raised when a model's price is unknown or expired. */
export class StalePriceError extends Error {
  readonly code = 'stale_price';
  readonly model: string;
  readonly reason: 'unknown' | 'expired' | 'stale';

  constructor(model: string, reason: 'unknown' | 'expired' | 'stale') {
    super(
      reason === 'expired'
        ? `Pricing for model '${model}' has expired (effectiveTo is in the past).`
        : reason === 'stale'
        ? `Pricing for model '${model}' has an unverified or out-of-date legacy audit date.`
        : `Pricing for model '${model}' is unknown.`,
    );
    this.name = 'StalePriceError';
    this.model = model;
    this.reason = reason;
  }
}

/**
 * Strictly parses an ISO `YYYY-MM-DD` date into a UTC Date. Returns undefined
 * for anything that is not a real calendar date (wrong shape, month 13,
 * Feb 30, non-zero-padded fields, ...).
 */
function parseIsoDateUtc(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return date;
}

const LEGACY_PRICING_SOURCES = new Set([
  'anthropic-pricing',
  'google-pricing',
  'openai-pricing',
  'deepinfra-pricing',
]);
const LEGACY_PRICE_MAX_AGE_DAYS = 60;

/**
 * Legacy direct-provider cards have no reliable live refresh path. Their audit
 * date is valid for at most 60 UTC calendar days; malformed, missing and future
 * dates fail closed for these exact sources only.
 */
export function isLegacyPriceStale(
  entry: Pick<TariffEntry, 'asOfDate' | 'sourceRef'> | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!entry || typeof entry.sourceRef !== 'string' || !LEGACY_PRICING_SOURCES.has(entry.sourceRef)) {
    return false;
  }
  const asOf = parseIsoDateUtc(entry.asOfDate);
  if (!asOf || !Number.isFinite(now.getTime())) return true;
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const ageMs = todayUtc - asOf.getTime();
  if (ageMs < 0) return true;
  const ageDays = Math.floor(ageMs / 86_400_000);
  return ageDays > LEGACY_PRICE_MAX_AGE_DAYS;
}

/**
 * True when `entry.effectiveTo` has passed. `effectiveTo` is INCLUSIVE: it is
 * the last UTC day the rate may be billed, so this returns false for any time
 * during the `effectiveTo` UTC day and true from 00:00:00Z of the following
 * UTC day onward.
 * A MALFORMED `effectiveTo` fails CLOSED (returns true), never false.
 * A missing `effectiveTo` means the rate has no expiry bound.
 */
export function isPriceExpired(
  entry: Pick<TariffEntry, 'effectiveTo'> | null | undefined,
  now: Date = new Date(),
): boolean {
  const raw = entry?.effectiveTo;
  if (raw === undefined || raw === null || raw === '') return false;
  const lastBillableDay = parseIsoDateUtc(raw);
  if (!lastBillableDay) return true; // malformed -> fail closed
  // Exclusive end boundary: the start of the UTC day after `effectiveTo`.
  const expiresAt = lastBillableDay.getTime() + 86_400_000;
  return now.getTime() >= expiresAt;
}

/**
 * Throws a typed `StalePriceError` when `model` is unknown, expired, or has an
 * unverified legacy audit date. Use before decisions that must not act on a
 * stale rate.
 */
export function assertPricingCurrent(model: string, now: Date = new Date()): void {
  const entry = Object.prototype.hasOwnProperty.call(MODEL_TARIFF, model)
    ? MODEL_TARIFF[model]
    : undefined;
  if (!entry) throw new StalePriceError(model, 'unknown');
  if (isPriceExpired(entry, now)) throw new StalePriceError(model, 'expired');
  if (isLegacyPriceStale(entry, now)) throw new StalePriceError(model, 'stale');
}
