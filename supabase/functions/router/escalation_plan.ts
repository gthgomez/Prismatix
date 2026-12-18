// Offline decision support only. Never dispatch or reuse a metering reservation.
import { type Candidate, lookup, rankRegistry, type Task } from '../_shared/model_intelligence.ts';

export interface Rejection {
  outcome: 'independent-reject' | 'unknown' | 'accepted' | 'transport-error';
  attempts: number;
  manual: boolean;
  partialStream: boolean;
  sideEffectsPossible: boolean;
  cancelled: boolean;
  specialMode: boolean;
  settledMicros: number;
  limitMicros: number;
}
export function planEscalation<T extends Candidate & { ceilingMicros: number }>(
  revalidated: T[],
  first: T,
  task: Task,
  state: Rejection,
  now = Date.now(),
) {
  if (
    state.outcome !== 'independent-reject' || state.attempts !== 1 ||
    [
      state.manual,
      state.partialStream,
      state.sideEffectsPossible,
      state.cancelled,
      state.specialMode,
    ].some((x) => x !== false) ||
    ![state.settledMicros, state.limitMicros].every((x) => Number.isSafeInteger(x) && x >= 0)
  ) return undefined;
  const previous = lookup(first.route, now);
  if (!previous) return undefined;
  const remaining = state.limitMicros - state.settledMicros;
  const next = rankRegistry(
    revalidated.filter((x) =>
      x.route.id !== first.route.id &&
      lookup(x.route, now)?.id !== previous.id && Number.isSafeInteger(x.ceilingMicros) &&
      Number.isFinite(x.cost.estimatedUsd) && x.cost.estimatedUsd >= 0 &&
      x.ceilingMicros >= Math.ceil(x.cost.estimatedUsd * 1e6) && x.ceilingMicros <= remaining
    ),
    task,
    'intelligence',
    now,
  );
  const old = previous.card;
  const threshold =
    task === 'terminal' || task === 'coding' || task === 'automation' || task === 'factual'
      ? old[task]
      : old.index;
  return next && next.score > threshold
    ? { routeId: next.selected.route.id, remainingMicros: remaining, dispatch: false }
    : undefined;
}
