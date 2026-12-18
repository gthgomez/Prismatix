// Apply only after account eligibility, modality, context and spend admission.
// Registry bands are provisional priors. They are not probabilities of success.
import { INTELLIGENCE_BAND_DEFINITIONS as bands } from '../_shared/model_benchmarks.ts';
import {
  type Candidate,
  lookup,
  type Objective,
  rankRegistry,
  type Task,
  veto,
} from '../_shared/model_intelligence.ts';

export type PolicyMode = 'legacy' | 'shadow' | 'active';
export function policyMode(value?: string): PolicyMode {
  return value === 'active' || value === 'legacy' ? value : 'shadow';
}

export function intentOf(input: string, images: number) {
  const q = input.trim().toLowerCase();
  if (images) return 'visual';
  // Low-information padding should not buy a higher band merely by being long.
  if (q.length >= 64 && /^([\s\S]{1,32})\1{3,}$/u.test(q)) return 'routine';
  if (
    /^(?:please )?(?:define|translate|extract|transcribe|summarize|format|list|who|where|when|what year|what is|what does)\b/
      .test(q)
  ) return 'routine';
  const technical =
    /\b(?:code|repo|repository|compiler|api|typescript|javascript|python|sql|postgresql|database|schema|hook|function|algorithm|server|module|class|method|test suite|patch|build|runtime|query|component|migration|thread|async|node\.js)\b/
      .test(q);
  if (/\b(?:prove|disprove|derive|deduce|counterexample)\b/.test(q)) return 'reasoning';
  const analysis =
    /\b(?:analy[sz]e|solve|assess|explain|debate|evaluate|formulate|justify|calculate|determine|compare|find|demonstrate|show|give|construct|write|estimate|test)\b/
      .test(q);
  if (
    analysis &&
    /\b(?:trade-?offs?|proof|hypothesis|game theor\w*|probability|theorem|byzantine|causal|implications|optimality)\b/
      .test(q)
  ) return 'reasoning';
  if (
    technical &&
    /\b(?:fix|debug|repair|refactor|migrate|implement|optimize|diagnose|redesign|design|troubleshoot|backpressure|concurrency|deadlock|leak|race condition|regression|failing|intermittent|retry|idempotent)\b/
      .test(q)
  ) return 'engineering';
  if (
    technical && analysis && /\b(?:solve|algorithm|complexity|asymptotic|constraints?)\b/.test(q)
  ) return 'engineering';
  return 'unknown';
}

export function taskOf(input: string, images: number): Task {
  const text = input.trim().toLowerCase().replace(/^[¿¡]/, '');
  if (images) return 'visual';
  // Multi-step instructions can contain a more demanding second task.
  if (
    /\b(?:and|then|y)\s+(?:prove|derive|disprove|demuestra)\b|\b(?:what is the probability|show why|prove that)\b/
      .test(text)
  ) return 'reasoning';
  if (
    /\b(?:and|then|y)\s+(?:fix|implement|debug|refactor|repair)\b/.test(text) &&
    /\b(?:code|sql|python|typescript|api|server|function)\b/.test(text)
  ) return 'coding';
  if (
    /^(?:good morning|good evening|good afternoon|hi|hey|hello|thanks|thank you|hola|gracias)[!.? ]*$/
      .test(text)
  ) return 'routine';
  if (/^(?:turn|convert)\b.*\b(?:into|to) (?:csv|json|xml|markdown)\b/.test(text)) return 'routine';
  if (/\b(?:gist|tl;dr)\b/.test(text)) return 'summary';
  if (/^(?:please )?(?:summarize|summarise|resumir|resume el|condense)\b/.test(text)) {
    return 'summary';
  }
  if (
    /^(?:please )?(?:translate|extract|transcribe|reformat|format|traduce|extrae|formatea)\b/.test(
      text,
    )
  ) return 'routine';
  if (/^(?:who|where|when|what (?:is|are|year|does)|define|quién|qué es)\b/.test(text)) {
    return 'factual';
  }
  if (
    /\b(?:terminal|shell|cli|bash|powershell|npm|git)\b/.test(text) &&
    /\b(?:run|diagnose|fix|debug|execute|repair|investigate|fail|fails|failing)\b/.test(text)
  ) return 'terminal';
  if (/\b(?:automate|workflow|automation|batch process|automatiza)\b/.test(text)) {
    return 'automation';
  }
  if (
    /\b(?:corrige|depura|implementa|arregla)\b/.test(text) &&
    /\b(?:python|código|función|sql)\b/.test(text)
  ) return 'coding';
  if (
    /\b(?:write|create|build|explain|leaks?|crashes|fails)\b/.test(text) &&
    /\b(?:code|react|function|api|module|component|python|sql|javascript)\b/.test(text)
  ) return 'coding';
  const initial = intentOf(input, images);
  return initial === 'engineering' ? 'coding' : initial;
}

export function rankBalanced<T extends Candidate>(
  eligible: T[],
  legacy: T,
  prompt: string,
  images: number,
  goal: Objective = 'balanced',
) {
  const task = taskOf(prompt, images);
  // Never mix the old 0-100 composite with the new task metrics.
  const known = eligible.filter((c) => lookup(c.route));
  if (
    known.some((c) => c.route.provider === 'openrouter') || known.length >= 2 ||
    goal !== 'balanced' ||
    eligible.some((c) => veto(c.route, task))
  ) {
    const pick = rankRegistry(eligible, task, goal);
    const fallback = eligible.find((c) => !veto(c.route, task));
    return {
      intent: task,
      selected: pick?.selected ?? fallback ?? legacy,
      fallback: !pick,
      basis: pick?.basis ??
        (!fallback
          ? 'no-healthy-route'
          : fallback === legacy
          ? 'legacy-fallback'
          : 'health-fallback'),
      score: pick?.score,
    };
  }
  // Compatibility path for older direct-only accounts and the original rubric.
  const intent = intentOf(prompt, images);
  const floor = intent === 'engineering'
    ? bands.high.minScore
    : intent === 'reasoning'
    ? bands.frontier.minScore
    : 0;
  const qualifying = eligible.filter((c) =>
    !floor ||
    (c.route.provider !== 'openrouter' && (c.benchmark ?? -1) >= floor &&
      (intent !== 'reasoning' || c.route.supportsReasoning))
  );
  // Stable input ordering resolves equal costs by the prior policy.
  const cheapest = qualifying.reduce<T | undefined>(
    (best, item) => !best || item.cost.estimatedUsd < best.cost.estimatedUsd ? item : best,
    undefined,
  );
  if (intent === 'unknown' || intent === 'visual' || !cheapest) {
    return { intent, selected: legacy, fallback: true, basis: 'legacy-fallback', score: undefined };
  }
  return { intent, selected: cheapest, fallback: false, basis: 'legacy-bands', score: undefined };
}
