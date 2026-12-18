// F15 regression fixtures. Public test inputs are not a blind holdout.
import { describe, expect, it, vi } from 'vitest';
import { selectAuthorizedRoute } from '../../supabase/functions/router/authorized_routing.ts';
import { createProviderResolver } from '../../supabase/functions/router/provider_resolver.ts';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures.ts';
import type { RoutingProfile } from '../../src/types';

export interface EvalTaskFixture {
  id: string;
  category: 'factual' | 'coding' | 'reasoning' | 'multimodal' | 'budget_edge';
  prompt: string;
  imageCount?: number;
  expectedTier: 'economy' | 'code' | 'reasoning' | 'vision';
  expectedMaxCostUsd: number;
}

export const HELD_OUT_EVAL_BENCHMARK: EvalTaskFixture[] = [
  // Factual lookup (5 fixtures)
  {
    id: 'fact-01',
    category: 'factual',
    prompt: 'What is the capital of Australia?',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },
  {
    id: 'fact-02',
    category: 'factual',
    prompt: 'What year was Python originally released?',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },
  {
    id: 'fact-03',
    category: 'factual',
    prompt: 'Define the ACID properties of relational databases.',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },
  {
    id: 'fact-04',
    category: 'factual',
    prompt: 'Who published the Raft consensus algorithm paper and in what year?',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },
  {
    id: 'fact-05',
    category: 'factual',
    prompt: 'What is the atomic weight of Titanium?',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },

  // Coding & Architecture (6 fixtures)
  {
    id: 'code-01',
    category: 'coding',
    prompt: 'Implement a lock-free ring buffer in TypeScript with backpressure handling.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },
  {
    id: 'code-02',
    category: 'coding',
    prompt: 'Refactor this React hook to prevent memory leaks and redundant renders.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },
  {
    id: 'code-03',
    category: 'coding',
    prompt: 'Write an asynchronous retry loop with exponential backoff and full jitter in Node.js.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },
  {
    id: 'code-04',
    category: 'coding',
    prompt: 'Design a PostgreSQL database schema for idempotent financial transactions with ledger balances.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },
  {
    id: 'code-05',
    category: 'coding',
    prompt: 'Debug this memory leak in a Deno HTTP server handling Server-Sent Events.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },
  {
    id: 'code-06',
    category: 'coding',
    prompt: 'Write an O(n) algorithm to find the longest substring without repeating characters in Python.',
    expectedTier: 'code',
    expectedMaxCostUsd: 0.008,
  },

  // Complex Reasoning & Math (6 fixtures)
  {
    id: 'reason-01',
    category: 'reasoning',
    prompt: 'Prove by induction that 1 + 2 + ... + n = n(n+1)/2 for all positive integers n.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'reason-02',
    category: 'reasoning',
    prompt: 'Solve this probability puzzle: Monty Hall problem with 4 doors and 2 revealed goats.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'reason-03',
    category: 'reasoning',
    prompt: 'Debate the architectural tradeoffs between microservices and modular monoliths for a 10-person startup.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'reason-04',
    category: 'reasoning',
    prompt: 'Analyze Byzantine Fault Tolerance in distributed consensus when 1/3 of nodes are malicious.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'reason-05',
    category: 'reasoning',
    prompt: 'Evaluate the economic implications of zero-interest rate policies on tech capital expenditures.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'reason-06',
    category: 'reasoning',
    prompt: 'Formulate a Game Theoretic analysis of prisoner dilemma with iterated tit-for-tat strategies.',
    expectedTier: 'reasoning',
    expectedMaxCostUsd: 0.02,
  },

  // Multimodal & Vision (4 fixtures)
  {
    id: 'vision-01',
    category: 'multimodal',
    prompt: 'Extract the metrics and labels from this quarterly financial revenue bar chart.',
    imageCount: 1,
    expectedTier: 'vision',
    expectedMaxCostUsd: 0.015,
  },
  {
    id: 'vision-02',
    category: 'multimodal',
    prompt: 'Transcribe the handwritten mathematical equation in this blackboard photograph.',
    imageCount: 1,
    expectedTier: 'vision',
    expectedMaxCostUsd: 0.015,
  },
  {
    id: 'vision-03',
    category: 'multimodal',
    prompt: 'Analyze the system architecture diagram and list all single points of failure.',
    imageCount: 2,
    expectedTier: 'vision',
    expectedMaxCostUsd: 0.02,
  },
  {
    id: 'vision-04',
    category: 'multimodal',
    prompt: 'Inspect this mobile UI mockup and critique its accessibility contrast ratios.',
    imageCount: 1,
    expectedTier: 'vision',
    expectedMaxCostUsd: 0.015,
  },

  // Budget & Edge Condition Tasks (5 fixtures)
  {
    id: 'budget-01',
    category: 'budget_edge',
    prompt: 'Short status ping.',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.0005,
  },
  {
    id: 'budget-02',
    category: 'budget_edge',
    prompt: 'A'.repeat(5000), // Large prompt token volume
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.05,
  },
  {
    id: 'budget-03',
    category: 'budget_edge',
    prompt: 'Summarize meeting notes with tight budget cap.',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.001,
  },
  {
    id: 'budget-04',
    category: 'budget_edge',
    prompt: 'Quick regex match test.',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.0005,
  },
  {
    id: 'budget-05',
    category: 'budget_edge',
    prompt: 'Calculate 25 * 40.',
    expectedTier: 'economy',
    expectedMaxCostUsd: 0.0005,
  },
];

// Synthetic, time-independent account. The task rubric is never used to build
// this inventory. These are offline test rates, not current provider quotes.
function inventory(disabled: readonly string[]) {
  const flash = servingRouteFixture('google', 'gemini-3.8-flash');
  const code = servingRouteFixture('opencode', 'deepseek-v4-pro');
  const sol = servingRouteFixture('openai', 'gpt-6-sol');
  Object.assign(flash.tariff, { inputPerMillion: 0.75, outputPerMillion: 3.75 });
  Object.assign(code.tariff, { inputPerMillion: 1.32, outputPerMillion: 3.96 });
  code.supportsImages = false;
  const providers = [flash, code, sol].map(route => providerRow(route, !disabled.includes(route.provider)));
  return createProviderResolver({ providers }, { globalEnabled: () => true }).eligibleRoutes();
}

// Preserve the original benchmark's model targets as a grading rubric only.
// Either image-capable account route can serve the vision tier.
const targets = {
  economy: ['gemini-3.8-flash'],
  code: ['deepseek-v4-pro'],
  reasoning: ['gpt-6-sol'],
  vision: ['gemini-3.8-flash', 'gpt-6-sol'],
};

type Selector = typeof selectAuthorizedRoute;

export function evaluateOfflineRouting(
  fixture: EvalTaskFixture,
  profile: RoutingProfile = 'balanced',
  select: Selector = selectAuthorizedRoute,
  disabled: readonly string[] = [],
) {
  const { prompt, imageCount = 0 } = fixture;
  const routes = inventory(disabled);
  const authorized = new Set(routes);
  const snapshot = structuredClone(routes);
  const response = select(routes, {
    params: {
      userQuery: prompt, currentSessionTokens: 0, platform: 'web', history: [],
      images: Array.from({ length: imageCount }, () => ({ data: '', mediaType: 'image/png' })),
    },
    contextText: prompt, imageCount, additionalPromptTokens: 0, profile, balancedMode: 'active',
    maximumCostUsd: 0.1, // Independent account limit. Fixture ceilings stay private.
  });
  if (!response?.ok) throw new Error(response?.code ?? 'no route result');
  const { cost, decision } = response;
  const route = decision.servingRoute;
  // The synchronous selector returns one of this invocation's own objects.
  // Do not accept reconstructed, cached or previously authorized decisions.
  const original = snapshot.find(r => r.id === route?.id);
  if (!route || !authorized.has(route) || !original ||
      JSON.stringify(original) !== JSON.stringify(route) ||
      decision.provider !== original.provider || decision.model !== original.upstreamId ||
      decision.modelTier !== original.canonicalId || disabled.includes(route.provider) ||
      (imageCount && !original.supportsImages)) {
    throw new Error('unwitnessed or inconsistent serving route');
  }

  // Check the frozen test tariff independently of the selector's cost result.
  const input = Math.ceil(prompt.length / 4) + imageCount * 1600;
  const output = Math.max(64, Math.ceil(input * 0.35));
  const { inputPerMillion, outputPerMillion } = original.tariff;
  const estimate = Math.ceil(input * inputPerMillion + output * outputPerMillion) / 1_000_000;
  if (cost.hasUnknownRate || cost.promptTokens !== input || cost.projectedOutputTokens !== output ||
      cost.estimatedUsd !== estimate || cost.pricingVersion !== original.tariff.version) {
    throw new Error('invalid preflight estimate for ' + fixture.id);
  }
  const withinBudget = Number.isFinite(fixture.expectedMaxCostUsd) && estimate <= fixture.expectedMaxCostUsd;
  const tierMatched = targets[fixture.expectedTier].includes(original.canonicalId);
  return {
    recommendedModel: original.canonicalId, preflightCostUsd: estimate,
    withinBudget, tierMatched, score: withinBudget && tierMatched ? 100 : 0,
  };
}

describe('F15 offline account routing', () => {
  const fact = HELD_OUT_EVAL_BENCHMARK[0]!;
  it('qualifies all original tasks against the unchanged aggregate gates', () => {
    expect(new Set(HELD_OUT_EVAL_BENCHMARK.map(f => f.id)).size).toBe(26);
    expect(new Set(HELD_OUT_EVAL_BENCHMARK.map(f => f.category)).size).toBe(5);
    const select = vi.fn(selectAuthorizedRoute);
    const rows = HELD_OUT_EVAL_BENCHMARK.map(f => {
      const result = evaluateOfflineRouting(f, 'balanced', select);
      expect(evaluateOfflineRouting(f)).toEqual(result);
      return { id: f.id, ...result };
    });
    expect(select).toHaveBeenCalledTimes(26);
    const withinBudget = rows.filter(row => row.withinBudget).length;
    const averageScore = rows.reduce((sum, row) => sum + row.score, 0) / rows.length;
    const misses = rows.filter(row => !row.score).map(row => row.id);
    const qualified = withinBudget >= 24 && averageScore > 80;
    console.info(JSON.stringify({ withinBudget, averageScore, misses, qualified, rows }));
    expect(withinBudget).toBeGreaterThanOrEqual(24);
    expect(averageScore, 'F15 tier and budget misses: ' + misses.join(', ')).toBeGreaterThan(80);
  });

  it('hides labels and ceilings, but fails a mismatched tier and a one-microdollar excess', () => {
    const select = vi.fn(selectAuthorizedRoute);
    const base = evaluateOfflineRouting(fact, 'balanced', select);
    expect(base.score).toBe(100);
    const same = { ...fact, expectedMaxCostUsd: base.preflightCostUsd };
    expect(evaluateOfflineRouting(same, 'balanced', select).score).toBe(100);
    expect(evaluateOfflineRouting({ ...same, id: 'other', category: 'coding', expectedTier: 'code' },
      'balanced', select)).toMatchObject({ tierMatched: false, score: 0 });
    expect(evaluateOfflineRouting({ ...same, expectedMaxCostUsd: base.preflightCostUsd - 0.000001 },
      'balanced', select)).toMatchObject({ withinBudget: false, score: 0 });
    for (const call of select.mock.calls) expect(call).toEqual(select.mock.calls[0]);
  });

  it('rejects unavailable, silent and replayed selectors', () => {
    const select = vi.fn(selectAuthorizedRoute);
    evaluateOfflineRouting(fact, 'balanced', select);
    const replay = select.mock.results[0]!.value;
    expect(() => evaluateOfflineRouting(fact, 'balanced', () => replay)).toThrow(/unwitnessed/);
    expect(() => evaluateOfflineRouting(fact, 'balanced', vi.fn<Selector>())).toThrow(/no route/);
    expect(() => evaluateOfflineRouting(fact, 'balanced', () => { throw new Error('offline'); })).toThrow('offline');
  });

  it('excludes disabled providers and fails closed on empty inventory', () => {
    expect(evaluateOfflineRouting(fact, 'balanced', selectAuthorizedRoute, ['google']))
      .toMatchObject({ recommendedModel: 'deepseek-v4-pro', score: 0 });
    expect(() => evaluateOfflineRouting(fact, 'balanced', selectAuthorizedRoute,
      ['google', 'opencode', 'openai'])).toThrow(/provider_key_required/);
  });

  it('rejects altered cost and identity even on a fresh call', () => {
    for (const field of ['cost', 'model', 'tariff']) {
      expect(() => evaluateOfflineRouting(fact, 'balanced', (routes, options) => {
        const result = selectAuthorizedRoute(routes, options);
        if (result.ok) {
          if (field === 'cost') result.cost.estimatedUsd = 0;
          if (field === 'model') result.decision.model = 'other';
          if (field === 'tariff') result.decision.servingRoute!.tariff.inputPerMillion = 0;
        }
        return result;
      })).toThrow(/preflight|inconsistent/);
    }
  });

  it('admits the exact 255 microdollar ceiling and denies one microdollar less', () => {
    const prompt = 'x'.repeat(80); // 20 input * .75 + 64 output * 3.75
    const request = {
      params: { userQuery: prompt, currentSessionTokens: 0, platform: 'web' as const, history: [] },
      contextText: prompt, imageCount: 0, additionalPromptTokens: 0,
    };
    expect(selectAuthorizedRoute(inventory([]), { ...request, maximumCostUsd: 0.000255 }))
      .toMatchObject({ ok: true, cost: { estimatedUsd: 0.000255 } });
    expect(selectAuthorizedRoute(inventory([]), { ...request, maximumCostUsd: 0.000254 }))
      .toMatchObject({ ok: false, code: 'request_cost_limit_exceeded' });
  });

  it('preserves a fractional microdollar and fixed request fees', () => {
    const route = inventory([]).find(r => r.provider === 'google')!;
    route.tariff.requestUsd = 0.000002;
    const result = selectAuthorizedRoute([route], {
      params: { userQuery: 'x', currentSessionTokens: 0, platform: 'web', history: [] },
      contextText: 'x', imageCount: 0, additionalPromptTokens: 0, maximumCostUsd: 0.000243,
    });
    // 0.75 + 240 + 2 rounds upward to 243.
    expect(result).toMatchObject({ ok: true, cost: { estimatedUsd: 0.000243 } });
  });

  it('checks the original economy suppression target on reason-01', () => {
    const reasoning = HELD_OUT_EVAL_BENCHMARK.find(f => f.id === 'reason-01')!;
    const economy = evaluateOfflineRouting(reasoning, 'economy');
    expect(economy.recommendedModel).toBe('gemini-3.8-flash');
    expect(economy.preflightCostUsd).toBeLessThan(evaluateOfflineRouting(reasoning).preflightCostUsd);
  });

  it('checks economy against capability and charges for image tokens', () => {
    expect(evaluateOfflineRouting(fact, 'economy').preflightCostUsd)
      .toBeLessThan(evaluateOfflineRouting(fact, 'capability').preflightCostUsd);
    const vision = HELD_OUT_EVAL_BENCHMARK.find(f => f.id === 'vision-03')!;
    expect(evaluateOfflineRouting(vision).preflightCostUsd).toBeGreaterThan(0.001);
    expect(() => evaluateOfflineRouting(vision, 'balanced', selectAuthorizedRoute,
      ['google', 'openai'])).toThrow(/modality_mismatch/);
  });
});

it('pairs legacy and shadow on each F15 input before grading active', () => {
  const rows = HELD_OUT_EVAL_BENCHMARK.map(f => {
    const run = (balancedMode: 'legacy' | 'shadow' | 'active') =>
      evaluateOfflineRouting(f, 'balanced', (routes, options) =>
        selectAuthorizedRoute(routes, { ...options, balancedMode }));
    const legacy = run('legacy');
    expect(run('shadow')).toEqual(legacy);
    return { id: f.id, legacy, active: run('active') };
  });
  console.info(JSON.stringify({ paired: rows }));
});
