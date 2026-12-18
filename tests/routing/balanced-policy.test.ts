import { describe, expect, it } from 'vitest';
import { servingRouteFixture } from '../helpers/serving-route-fixtures.ts';
import { selectAuthorizedRoute as select } from '../../supabase/functions/router/authorized_routing.ts';
import { policyMode, type PolicyMode } from '../../supabase/functions/router/balanced_policy.ts';

const flash = servingRouteFixture('google', 'gemini-3.8-flash');
const code = servingRouteFixture('opencode', 'deepseek-v4-pro');
const sol = servingRouteFixture('openai', 'gpt-6-sol');
Object.assign(flash.tariff, { inputPerMillion: .75, outputPerMillion: 3.75 });
Object.assign(code.tariff, { inputPerMillion: 1.32, outputPerMillion: 3.96 });
code.supportsImages = false;
const all = [flash, code, sol];
const request = (userQuery: string, balancedMode?: PolicyMode) => ({
  params: { userQuery, currentSessionTokens: 0, platform: 'web' as const, history: [] },
  contextText: userQuery, imageCount: 0, additionalPromptTokens: 0, maximumCostUsd: .1, balancedMode,
});
const bug = 'Diagnose an intermittent deadlock in this database';
const proof = 'Disprove the conjecture by finding a counterexample';
describe('Balanced rollout', () => {
  it('keeps activation explicit', () => {
    expect([undefined, 'true', 'ACTIVE', 'active', 'legacy'].map(policyMode))
      .toEqual(['shadow','shadow','shadow','active','legacy']);
  });
  it.each([
    [bug, code], ['Optimize this SQL query', code], ['Repair a failing Python module', code],
    [proof, sol], ['Derive the stationary distribution', sol],
    ['What is a proof of purchase?', flash], ['Translate this theorem into Dutch', flash],
    ['Define a deadlock in SQL', flash], ['List the implications in one line', flash],
  ] as const)('compares both modes for %s', (q, expected) => {
    const legacy = select(all, request(q, 'legacy'));
    const shadow = select(all, request(q));
    const active = select([...all].reverse(), request(q, 'active'));
    if (!legacy.ok || !shadow.ok || !active.ok) throw Error('unexpected denial');
    expect(shadow.decision).toEqual(legacy.decision);
    expect(shadow.cost).toEqual(legacy.cost);
    expect(active.decision.servingRoute).toEqual(expected);
    expect(shadow.comparison).toMatchObject({ proposedModel: expected.canonicalId, proposedUsd: active.cost.estimatedUsd });
    expect(JSON.stringify(shadow.comparison)).not.toContain(q);
  });
  it('does not use the floor as permission to exceed a cap or context', () => {
    const only = select([flash], request(bug));
    if (!only.ok) throw Error(only.code);
    expect(select(all, { ...request(bug,'active'), maximumCostUsd: only.cost.estimatedUsd }))
      .toMatchObject({ ok:true, decision:{servingRoute:flash}, comparison:{fallback:true} });
    expect(select([flash, {...code, contextWindow: 1}], request(bug,'active')))
      .toMatchObject({ ok:true, decision:{servingRoute:flash} });
    expect(select(all, {...request(proof,'active'), maximumCostUsd:0})).toMatchObject({ok:false});
  });
  it('retains legacy for unsupported intent, images, and missing evidence', () => {
    for (const [pool, req] of [
      [all, request('Escribe una canción', 'active')],
      [all, {...request(bug,'active'),imageCount:1}],
      [[servingRouteFixture('openai','gpt-6.3-astra')],request(proof,'active')],
      [[flash,{...sol,supportsReasoning:false}],request(proof,'active')],
    ] as const) {
      const a = select([...pool],req);
      const b = select([...pool],{...req,balancedMode:'legacy'});
      if (!a.ok || !b.ok) throw Error('unexpected denial');
      expect(a.comparison?.fallback).toBe(true);
      expect(a.decision.servingRoute).toEqual(b.decision.servingRoute);
    }
  });
  it('leaves manual routing and other profiles unchanged', () => {
    for (const opt of [{manual:flash.id},{profile:'economy'},{profile:'capability'}] as const) {
      const a = select(all,{...request(proof,'active'),...opt});
      const b = select(all,{...request(proof,'legacy'),...opt});
      if (!a.ok || !b.ok) throw Error('unexpected denial');
      expect(a.comparison).toBeUndefined();
      expect(a.decision).toEqual(b.decision);
    }
  });
});

it('preserves admission and shadow decisions across inventory subsets, modality and caps', () => {
  for (const q of [bug, proof, 'Read the attached photo', 'xy'.repeat(2500)]) {
    for (let mask = 0; mask < 8; mask++) {
      const routes = all.filter((_,i) => mask & (1 << i));
      for (const maximumCostUsd of [0, .00026, .0005, .1]) {
        for (const imageCount of [0,1]) {
          const opts = {...request(q), maximumCostUsd, imageCount};
          const a = select(routes, {...opts,balancedMode:'legacy'});
          const b = select(routes, opts);
          const c = select(routes, {...opts,balancedMode:'active'});
          if (!a.ok || !b.ok || !c.ok) {
            expect(b).toEqual(a);
            expect(c).toEqual(a);
            continue;
          }
          expect(b.decision).toEqual(a.decision);
          expect(b.cost).toEqual(a.cost);
          expect(b.comparison?.proposedModel).toBe(c.decision.modelTier);
          expect(c.cost.estimatedUsd).toBeLessThanOrEqual(maximumCostUsd);
          expect(routes).toContain(c.decision.servingRoute);
          if (imageCount) expect(c.decision.servingRoute?.supportsImages).toBe(true);
        }
      }
    }
  }
});
