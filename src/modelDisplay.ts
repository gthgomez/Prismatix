import { getProviderPlugin, isProviderId } from './providerRegistry';
import type { ServingRoute } from '../supabase/functions/_shared/serving_routes';
import { MODEL_CATALOG } from './modelCatalog';
import type { Message, RouteExplanation, RouterModel } from './types';

type ModelIdentity = Pick<Message, 'provider' | 'model' | 'modelId' | 'reportedModel'>;
type DisplayRoute = Pick<ServingRoute, 'provider' | 'upstreamId' | 'canonicalId' | 'id' | 'name'>;

// A connected account can offer models outside the bundled pricing catalog.
// Resolve display identity only. Never infer prices or routing eligibility.
export function reportedModelName(msg: ModelIdentity, routes: readonly DisplayRoute[]): string | undefined {
  if (msg.model) return undefined;
  const id = msg.reportedModel || msg.modelId;
  if (!id) return undefined;
  const route = routes.find(candidate =>
    candidate.provider === msg.provider &&
    (candidate.upstreamId === id || candidate.id === id ||
      (candidate.canonicalId === id && candidate.upstreamId === msg.modelId))
  );
  const name = route?.name.trim();
  if (name && name !== id && name !== route?.upstreamId) return name;
  // Saved answers can outlive an account connection. Keep the full version.
  if (msg.provider === 'openai' && /^gpt-\d+(?:\.\d+)?(?:-[a-z0-9]+)*$/i.test(id)) {
    return id.replace(/^gpt-/i, 'GPT-').replace(/-([a-z])/gi, (_, first: string) => ' ' + first.toUpperCase());
  }
  return route?.upstreamId;
}

/** Compact label for the assistant message model pill; full detail in title / popover. */
export function assistantModelPillDisplay(
  msg: ModelIdentity,
  reportedName?: string,
): { label: string; title: string } {
  if (!msg.model) {
    const id = msg.reportedModel || msg.modelId;
    if (!id) return { label: '', title: '' };
    return {
      label: reportedName || `Unrecognized model: ${id}`,
      title: `Server model ID: ${id}. No local catalog price is applied.`,
    };
  }
  const cat = MODEL_CATALOG[msg.model as RouterModel];
  const label = cat?.shortName ?? (msg.modelId || msg.model);
  const titleParts: string[] = [];
  if (cat?.name) titleParts.push(cat.name);
  else titleParts.push(msg.model);
  if (msg.modelId && msg.modelId !== msg.model) {
    titleParts.push(msg.modelId);
  }
  return { label, title: titleParts.join(' — ') };
}

export interface RouteExplanationRow {
  label: string;
  value: string;
}

const ROLE_LABELS: Record<string, string> = {
  economy: 'Economy (cheapest)',
  fast: 'Fast',
  balanced: 'Balanced',
  strong: 'Strong',
  max: 'Maximum capability',
  vision_fast: 'Vision (fast)',
  vision_strong: 'Vision (strong)',
  code_review: 'Code review',
  cheap_critic: 'Critic (cheap)',
};

const GATEWAY_LABELS: Record<string, string> = {
  opencode: 'OpenCode gateway',
  openrouter: 'OpenRouter gateway',
  direct_fallback: 'Legacy direct provider',
};

/** Human-readable label for a routing role, or the raw value when unknown. */
export function routeRoleLabel(role?: string): string | undefined {
  if (!role) return undefined;
  return ROLE_LABELS[role] ?? role;
}

/**
 * Builds the "why Auto picked this" rows shown in the message metadata popover
 * from the route explanation returned by the router (X-Route-Decision).
 * Returns only rows with data, so manual-override or legacy messages degrade
 * gracefully.
 */
export function buildRouteExplanationRows(
  msg: Pick<Message, 'routeInfo' | 'cost' | 'provider'>,
): { rows: RouteExplanationRow[]; priceWarning?: string } {
  const info: RouteExplanation | undefined = msg.routeInfo;
  if (!info) return { rows: [] };

  const rows: RouteExplanationRow[] = [];

  const chosenBy = info.selection === 'override' ? 'Your manual pick' : 'Auto routing';
  rows.push({ label: 'Chosen by', value: chosenBy });

  const roleLabel = routeRoleLabel(info.role);
  if (roleLabel) rows.push({ label: 'Routing role', value: roleLabel });

  rows.push({ label: 'Why', value: info.reason });

  if (info.gateway) {
    // The account router also uses direct_fallback for direct API and
    // routed connections. Only fallbackUsed records an actual retry.
    const provider = msg.provider && isProviderId(msg.provider) ? msg.provider : undefined;
    const gateway = info.gateway === 'direct_fallback' && provider
      ? GATEWAY_LABELS[provider] ?? getProviderPlugin(provider).label
      : GATEWAY_LABELS[info.gateway] ?? info.gateway;
    rows.push({ label: 'Gateway', value: gateway });
  }

  if (info.fallbackUsed !== undefined) {
    rows.push({
      label: 'Fallback',
      value: info.fallbackUsed ? 'Yes (see why above)' : 'No — first choice worked',
    });
  }

  // Never present a numeric cost basis when the price is unknown; the
  // fail-closed policy surfaces priceWarning instead.
  if (info.priceKnown !== false && msg.cost?.estimatedUsd !== undefined) {
    const versionSuffix = msg.cost.pricingVersion ? ` · prices ${msg.cost.pricingVersion}` : '';
    rows.push({
      label: 'Est. cost basis',
      value: `≈$${msg.cost.estimatedUsd.toFixed(6)}${versionSuffix}`,
    });
  }

  const priceWarning = info.priceKnown === false
    ? 'Pricing for this model is unknown. Check the provider account for the actual charge.'
    : undefined;

  return { rows, priceWarning };
}
