import registry from './model_intelligence.json' with { type: 'json' };
import observations from './reviewed_outcomes.json' with { type: 'json' };
import type { ServingRoute } from './serving_routes.ts';

export type Task =
  | 'routine'
  | 'summary'
  | 'factual'
  | 'coding'
  | 'terminal'
  | 'automation'
  | 'reasoning'
  | 'visual'
  | 'unknown';
export type Objective = 'balanced' | 'fast' | 'intelligence' | 'engineering';
export function objective(value?: string): Objective {
  return value === 'fast' || value === 'intelligence' || value === 'engineering'
    ? value
    : 'balanced';
}
export interface Candidate {
  route: ServingRoute;
  cost: { estimatedUsd: number };
  benchmark?: number;
}
type Card = typeof registry.models[keyof typeof registry.models];
const fresh = (date: string, now: number, days: number) => {
  const age = now - Date.parse(date);
  return age >= 0 && age < days * 86400000;
};
// Exact upstream identities only. A reseller alias is never a model revision.
const native = new Map([
  ['claude-haiku-5-5', 'anthropic/claude-haiku-5.5'],
  ['claude-sonnet-5-5', 'anthropic/claude-sonnet-5.5'],
  ['claude-opus-5-5', 'anthropic/claude-opus-5.5'],
]);
export function lookup(route: ServingRoute, now = Date.now()) {
  const id = route.provider === 'openrouter'
    ? route.upstreamId
    : route.provider === 'anthropic'
    ? native.get(route.upstreamId) ?? ''
    : (['google', 'openai'].includes(route.provider)
      ? route.provider + '/' + route.upstreamId
      : '');
  if (!Object.prototype.hasOwnProperty.call(registry.models, id)) return undefined;
  const card = registry.models[id as keyof typeof registry.models];
  if (
    route.provider === 'openrouter' && route.canonicalId !== route.upstreamId &&
    route.canonicalId !== card.slug
  ) return undefined;
  return card.listed && fresh(card.asOf, now, 60) ? { id, card } : undefined;
}
function measure(c: Card, task: Task) {
  switch (task) {
    case 'coding':
      return c.coding;
    case 'terminal':
      return c.terminal;
    case 'automation':
      return c.automation;
    case 'factual':
      return c.factual;
    default:
      return c.index;
  }
}
// Screening hypotheses on different scales. Do not interpret them as pass probabilities.
const floors = {
  routine: 25,
  summary: 30,
  factual: 45,
  coding: 27,
  terminal: 40,
  automation: 60,
  reasoning: 40,
  visual: Infinity,
  unknown: Infinity,
};
export interface Observation {
  harness: string;
  task: string;
  modelId: string;
  endpoint: string;
  effort: string;
  evaluator: string;
  attempts: number;
  knownMicros: number;
  statuses: Record<string, number>;
  accepted: number;
  ungraded: number;
  missingCosts: number;
  cohortDigest: string;
  n: number;
  lower95: number;
  reliability: number;
  usdPerSuccess: number | null;
  p95Ms: number | null;
  eligible: boolean;
  synthetic: boolean;
}
export interface Evidence {
  version: number;
  asOf: string;
  rows: Observation[];
}
// Recompute derived values before a reviewed aggregate may change any decision.
function validAggregate(r: Observation) {
  const natural = (v: number) => Number.isSafeInteger(v) && v >= 0;
  if (
    !r || !r.statuses || ![r.accepted, r.n, r.attempts, r.knownMicros].every(natural) ||
    r.n < 30 || r.accepted > r.n || r.attempts < r.n || r.synthetic !== false ||
    r.ungraded !== 0 || r.missingCosts !== 0 || !r.evaluator ||
    typeof r.cohortDigest !== 'string' || !/^[0-9a-f]{64}$/.test(r.cohortDigest)
  ) return false;
  const counts = ['delivered', 'empty', 'error', 'cancelled', 'timeout'].map((key) =>
    r.statuses[key]!
  );
  if (
    !counts.every(natural) || counts.reduce((x, y) => x + y, 0) !== r.attempts ||
    r.accepted > counts[0]! || r.reliability !== counts[0]! / r.attempts
  ) return false;
  const z = 1.959963984540054, p = r.accepted / r.n, n = r.n;
  const lower = Math.max(
    0,
    (p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / (1 + z * z / n),
  );
  return Number.isFinite(r.lower95) && Math.abs(lower - r.lower95) < 1e-10 &&
    (r.accepted === 0
      ? r.usdPerSuccess === null
      : r.usdPerSuccess === r.knownMicros / 1e6 / r.accepted);
}
function matching(r: Observation, route: ServingRoute, card: Card, task: Task) {
  // Only a dated release can receive learned rankings. Public priors remain separate.
  return route.provider === 'openrouter' && route.canonicalId === card.slug &&
    r.modelId === card.slug && r.harness === 'prismatix' && r.task === task &&
    r.endpoint === route.provider && r.effort === 'default' && validAggregate(r);
}
export function veto(
  route: ServingRoute,
  task: Task,
  now = Date.now(),
  evidence: Evidence = observations,
) {
  if (!evidence.rows.length || evidence.version !== 1 || !fresh(evidence.asOf, now, 30)) {
    return false;
  }
  const hit = lookup(route, now);
  return !!hit && evidence.rows.some((r) =>
    matching(r, route, hit.card, task) &&
    (r.reliability < .95 || (r.ungraded === 0 && (r.lower95 < .8 || r.accepted === 0)))
  );
}
export function rankRegistry<T extends Candidate>(
  eligible: T[],
  task: Task,
  goal: Objective,
  now = Date.now(),
  evidence: Evidence = observations,
) {
  const observed = evidence.version === 1 && fresh(evidence.asOf, now, 30) ? evidence.rows : [];
  const pool = eligible.flatMap((item) => {
    const hit = lookup(item.route, now);
    if (!hit || (task === 'reasoning' && !item.route.supportsReasoning)) return [];
    if (veto(item.route, task, now, evidence)) return [];
    const score = measure(hit.card, task);
    if (score < floors[task]) return [];
    return [{ item, score, card: hit.card }];
  });
  if (!pool.length) return undefined;
  const paired = pool.flatMap((p) => {
    const rows = observed.filter((r) =>
      matching(r, p.item.route, p.card, task) && r.eligible === true &&
      Number.isSafeInteger(r.accepted) && r.accepted > 0 && r.accepted <= r.n && r.ungraded === 0 &&
      r.missingCosts === 0 &&
      r.lower95 >= .8 && r.lower95 <= 1 && r.reliability >= .95 && r.reliability <= 1 &&
      r.usdPerSuccess !== null && Number.isFinite(r.usdPerSuccess) && r.usdPerSuccess >= 0 &&
      r.p95Ms !== null && Number.isFinite(r.p95Ms) && r.p95Ms > 0 && r.evaluator && r.cohortDigest
    );
    return rows.length === 1 ? [{ ...p, row: rows[0]! }] : [];
  });
  // Never mix unmatched populations or claim a latency winner from one observation.
  const ref = paired[0]?.row;
  if (
    ref && new Set(paired.map((p) => p.card.slug)).size >= 2 &&
    paired.every((p) =>
      p.row.evaluator === ref.evaluator &&
      p.row.cohortDigest === ref.cohortDigest && p.row.n === ref.n
    )
  ) {
    paired.sort((a, b) =>
      (goal === 'fast'
        ? a.row.p95Ms! - b.row.p95Ms!
        : goal === 'balanced'
        ? a.row.usdPerSuccess! - b.row.usdPerSuccess!
        : b.row.lower95 - a.row.lower95) ||
      a.row.p95Ms! - b.row.p95Ms! || a.item.cost.estimatedUsd - b.item.cost.estimatedUsd
    );
    return { selected: paired[0]!.item, basis: 'paired-outcomes', score: paired[0]!.score };
  }
  if (goal === 'fast') return undefined;
  pool.sort((a, b) =>
    ((goal === 'intelligence' ||
        (goal === 'engineering' && ['coding', 'terminal', 'automation'].includes(task)))
      ? b.score - a.score
      : 0) || a.item.cost.estimatedUsd - b.item.cost.estimatedUsd || b.score - a.score
  );
  return { selected: pool[0]!.item, basis: 'public-prior', score: pool[0]!.score };
}
