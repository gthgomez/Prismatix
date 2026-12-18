import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lookup,
  objective,
  type Observation,
  rankRegistry,
} from '../../supabase/functions/_shared/model_intelligence.ts';
import { selectAuthorizedRoute as select } from '../../supabase/functions/router/authorized_routing.ts';
import { planEscalation } from '../../supabase/functions/router/escalation_plan.ts';
import { servingRouteFixture } from '../helpers/serving-route-fixtures.ts';
const day = '2026-12-17', now = Date.parse(day);
const make = (id: string, rate: number) => {
  const route = servingRouteFixture('openrouter', id);
  route.canonicalId = lookup(route, now)!.card.slug;
  Object.assign(route.tariff, { inputPerMillion: rate, outputPerMillion: rate });
  return { route, cost: { estimatedUsd: rate / 1000 }, ceilingMicros: Math.ceil(rate * 2000) };
};
const cheap = make('z-ai/glm-5.3-flash', .2),
  fast = make('deepseek/deepseek-v4.1-flash-1214', .4),
  big = make('openai/gpt-6.3-astra', 8),
  other = make('anthropic/claude-haiku-5.5', .3);
const pool = [cheap, fast, big, other], routes = pool.map((x) => x.route);
const opts = (userQuery: string) => ({
  balancedMode: 'active' as const,
  params: { userQuery, currentSessionTokens: 0, platform: 'web' as const, history: [] },
  contextText: userQuery,
  imageCount: 0,
  additionalPromptTokens: 0,
  maximumCostUsd: 1,
});
const row = (p: typeof cheap, price: number, ms: number): Observation => ({
  harness: 'prismatix',
  endpoint: 'openrouter',
  effort: 'default',
  task: 'routine',
  modelId: p.route.canonicalId,
  attempts: 50,
  knownMicros: Math.round(price * 49e6),
  statuses: { delivered: 50, error: 0, empty: 0, timeout: 0, cancelled: 0 },
  accepted: 49,
  ungraded: 0,
  missingCosts: 0,
  evaluator: 'fixture',
  cohortDigest: 'a'.repeat(64),
  n: 50,
  lower95: .895045564103622,
  reliability: 1,
  usdPerSuccess: price,
  p95Ms: ms,
  synthetic: false,
  eligible: true,
});
const a = row(cheap, .002, 50), b = row(fast, .001, 100);
const snapshot = (...rows: Observation[]) => ({ version: 1, asOf: day, rows });
describe('versioned identity and selection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());
  it('never transfers scores from the canonical slug, similarly named variants or an inactive endpoint', () => {
    for (
      const id of ['deepseek/deepseek-v4.1-flash', 'qwen/qwen3.8-flash-next', '__proto__', 'other']
    ) {
      expect(lookup({ ...fast.route, upstreamId: id })).toBeUndefined();
    }
    expect(lookup({ ...fast.route, provider: 'opencode' })).toBeUndefined();
    expect(lookup(servingRouteFixture('anthropic', 'claude-haiku-5-5'))?.id).toBe(
      'anthropic/claude-haiku-5.5',
    );
    expect(lookup(servingRouteFixture('anthropic', 'claude-haiku-5-5-preview'))).toBeUndefined();
    expect(lookup(fast.route)?.card.terminal).toBe(53);
    expect(lookup(fast.route, now - 1)).toBeUndefined();
    expect(lookup(fast.route, now + 60 * 86400000)).toBeUndefined();
  });
  it.each(
    [
      ['Hello', cheap],
      ['Prove this by induction', fast],
      ['Debug the Python code', other],
      ['Depura mi código Python', other],
      ['Diagnose a failing bash script', fast],
      ['Automate a workflow', cheap],
      ['Who wrote this novel?', big],
    ] as const,
  )('uses the relevant metric for %s', (q, item) => {
    expect(select(routes, opts(q))).toMatchObject({
      ok: true,
      decision: { servingRoute: item.route },
      comparison: { basis: 'public-prior' },
    });
  });
  it('keeps protected routes, caps and account tariffs in control', () => {
    const o = opts('Prove this result');
    for (
      const v of [
        { manual: cheap.route.id },
        { profile: 'economy' as const },
        { profile: 'capability' as const },
        { preserveSelection: true },
        { params: { ...o.params, hasVideoAssets: true } },
      ]
    ) {
      expect(select(routes, { ...o, ...v })).not.toHaveProperty('comparison');
    }
    expect(select(routes, { ...o, maximumCostUsd: 0 })).toMatchObject({ ok: false });
    expect(select(routes, { ...o, maximumCostUsd: .00002 })).toMatchObject({
      ok: true,
      comparison: { fallback: true },
    });
    expect(
      select([
        { ...cheap.route, tariff: { ...cheap.route.tariff, outputPerMillion: 40 } },
        fast.route,
      ], opts('Hi')),
    ).toMatchObject({ decision: { model: fast.route.upstreamId } });
    expect(select(routes, { ...o, balancedMode: 'shadow' })).toMatchObject({
      decision: { model: cheap.route.upstreamId },
      comparison: { proposedRoute: fast.route.id },
    });
    expect(select(routes, { ...o, objective: 'intelligence' })).toMatchObject({
      decision: { model: big.route.upstreamId },
    });
    expect(objective('FAST')).toBe('balanced');
  });
  it('requires exact cohorts and reliable observations before learning costs or latency', () => {
    expect(rankRegistry(pool, 'routine', 'balanced', now, snapshot(a, b))?.selected).toBe(fast);
    expect(rankRegistry(pool, 'routine', 'fast', now, snapshot(a, b))?.selected).toBe(cheap);
    const floating = { ...fast, route: { ...fast.route, canonicalId: fast.route.upstreamId } };
    expect(rankRegistry([cheap, floating], 'routine', 'fast', now, snapshot(a, b))).toBeUndefined();
    expect(
      rankRegistry(
        pool,
        'routine',
        'balanced',
        now,
        snapshot({ ...a, ungraded: 1, reliability: 0 }),
      )?.selected,
    ).toBe(cheap);
    for (
      const change of [
        { accepted: 0 },
        { accepted: 51 },
        { accepted: 1, lower95: .99 },
        { lower95: .99 },
        { knownMicros: 1 },
        { reliability: .98 },
        { attempts: 51 },
        { modelId: fast.route.upstreamId },
        { cohortDigest: 'fake' },
        { ungraded: 1 },
        { missingCosts: 1 },
        { n: 29 },
        { harness: 'babel' },
        { task: 'coding' },
        { endpoint: 'other' },
        { effort: 'max' },
        { cohortDigest: 'diff' },
        { synthetic: true },
        { evaluator: 'changed' },
        { usdPerSuccess: null },
        { eligible: false },
      ]
    ) {
      expect(rankRegistry(pool, 'routine', 'fast', now, snapshot(a, { ...b, ...change })))
        .toBeUndefined();
    }
    expect(rankRegistry(pool, 'routine', 'fast', now + 31 * 86400000, snapshot(a, b)))
      .toBeUndefined();
    expect(
      rankRegistry(
        pool,
        'routine',
        'balanced',
        now,
        snapshot({ ...a, attempts: 100, statuses: { ...a.statuses, error: 50 }, reliability: .5 }),
      )?.selected,
    ).not.toBe(cheap);
    expect(rankRegistry([cheap, cheap], 'routine', 'fast', now, snapshot(a))).toBeUndefined();
  });
  it('permits only a bounded, stronger shadow proposal after an independent rejection', () => {
    const state = {
      outcome: 'independent-reject' as const,
      attempts: 1,
      manual: false,
      partialStream: false,
      sideEffectsPossible: false,
      cancelled: false,
      specialMode: false,
      settledMicros: 500,
      limitMicros: 1300,
    };
    expect(planEscalation(pool, cheap, 'routine', state)).toEqual({
      routeId: fast.route.id,
      remainingMicros: 800,
      dispatch: false,
    });
    for (
      const v of [
        { manual: true },
        { sideEffectsPossible: true },
        { specialMode: true },
        { attempts: 2 },
        { partialStream: true },
        { cancelled: true },
        { settledMicros: -1 },
        { limitMicros: 1099 },
        { outcome: 'transport-error' as const },
      ]
    ) {
      expect(planEscalation(pool, cheap, 'routine', { ...state, ...v })).toBeUndefined();
    }
    expect(planEscalation(pool, big, 'routine', state)).toBeUndefined();
  });
});

it('keeps new account routes independent of names and inventory order', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    for (const item of pool) {
      const alt = { ...item.route, canonicalId: 'misleading-name', name: 'untrusted label' };
      expect(lookup(alt)).toBeUndefined();
      expect(lookup({ ...alt, canonicalId: lookup(item.route)!.card.slug })?.id).toBe(
        item.route.upstreamId,
      );
      expect(lookup({ ...alt, upstreamId: alt.upstreamId + '-preview' })).toBeUndefined();
    }
    const google = servingRouteFixture('google', 'gemini-3.8-flash');
    const openai = servingRouteFixture('openai', 'gpt-6.3-astra');
    expect(select([google, openai], opts('Prove this result'))).toMatchObject({
      decision: { model: openai.upstreamId },
      comparison: { basis: 'public-prior' },
    });
    const query = opts('Debug this Python module');
    for (const mask of Array.from({ length: 16 }, (_, i) => i)) {
      const subset = routes.filter((_, i) => (mask & (1 << i)));
      for (const maximumCostUsd of [0, .00002, .00004, 1]) {
        const options = { ...query, maximumCostUsd };
        const legacy = select(subset, { ...options, balancedMode: 'legacy' });
        const shadow = select(subset, { ...options, balancedMode: 'shadow' });
        const active = select(subset, options);
        if (!legacy.ok || !shadow.ok || !active.ok) {
          expect(active).toEqual(legacy);
          expect(shadow).toEqual(legacy);
        } else {
          expect(shadow.decision).toEqual(legacy.decision);
          expect(active.decision.servingRoute?.id).toBe(shadow.comparison?.proposedRoute);
          expect(active.cost.estimatedUsd).toBeLessThanOrEqual(maximumCostUsd);
        }
      }
    }
  } finally {
    vi.useRealTimers();
  }
});

it('declines invalid escalation estimates and rejects a negative or reused route', () => {
  const s = {
    outcome: 'independent-reject' as const,
    attempts: 1,
    manual: false,
    partialStream: false,
    sideEffectsPossible: false,
    cancelled: false,
    specialMode: false,
    settledMicros: 0,
    limitMicros: 5000,
  };
  for (const price of [-1, NaN, Infinity]) {
    expect(planEscalation([{ ...fast, cost: { estimatedUsd: price } }], cheap, 'routine', s, now))
      .toBeUndefined();
  }
  expect(planEscalation([cheap], cheap, 'routine', s, now)).toBeUndefined();
});
it('does not confuse release aliases and retains legacy on unqualified tasks', () => {
  const r = fast.route;
  expect(lookup({ ...r, canonicalId: 'deepseek/deepseek-v4.1-flash-20261214' }, now)?.id).toBe(
    r.upstreamId,
  );
  expect(lookup({ ...r, canonicalId: 'deepseek/deepseek-v4.1-flash-20261215' }, now))
    .toBeUndefined();
  expect(rankRegistry(pool, 'visual', 'balanced', now)).toBeUndefined();
  expect(rankRegistry(pool, 'unknown', 'balanced', now)).toBeUndefined();
});
