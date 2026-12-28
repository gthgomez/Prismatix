import type { ProviderId } from './provider_registry.ts';

export type InferenceProviderId = Exclude<ProviderId, 'brave'>;
export type InferenceProtocol = 'chat_completions' | 'responses' | 'anthropic_messages' | 'google_generate_content';
export type BillingArrangement = 'pay_as_you_go' | 'prepaid_credits' | 'subscription_allowance' | 'unknown';

export interface RouteTariff {
  version: string;
  source: string;
  expiresAt?: string;
  inputPerMillion: number;
  outputPerMillion: number;
  cachedReadPerMillion?: number;
  cachedWritePerMillion?: number;
  reasoningPerMillion?: number;
  requestUsd?: number;
  /** Conservative cash rates also apply when an allowance can spill into paid usage. */
  billing: Exclude<BillingArrangement, 'unknown'>;
}

/** Exact, client-safe route. Provider responses never supply an endpoint or credential. */
export interface ServingRoute {
  id: string;
  provider: InferenceProviderId;
  upstreamId: string;
  canonicalId: string;
  developer: string;
  name: string;
  protocol: InferenceProtocol;
  contextWindow: number;
  maxOutputTokens: number;
  supportsImages: boolean;
  supportsTools: boolean;
  supportsReasoning: boolean;
  tariff: RouteTariff;
}

/** Only the native adapter for this upstream ID accepts the Flash budget toggle. */
export function supportsFlashThinking(route: ServingRoute | undefined): boolean {
  return route?.protocol === 'google_generate_content' && route.upstreamId === 'gemini-2.5-flash';
}

export function servingRouteId(provider: InferenceProviderId, upstreamId: string): string {
  return `${provider}:${upstreamId}`;
}

// Catalogs can label embedding dimensions as text output tokens. Check both
// names so aliases and previously verified snapshots cannot enter chat.
const TEXT_EMBEDDING = /(?:^|[/:])\s*[a-z0-9.]+-embedding-/i;
export function isTextEmbeddingRoute(route: Pick<ServingRoute, 'upstreamId' | 'canonicalId'>): boolean {
  return TEXT_EMBEDDING.test(route.upstreamId) || TEXT_EMBEDDING.test(route.canonicalId);
}

export type InventoryStatus = 'verified' | 'unverified' | 'unavailable' | 'invalid_revoked' | 'restricted';

/** Snapshot fields stored beside the encrypted key and returned through the scoped configuration RPC. */
export interface ProviderInventory {
  status: InventoryStatus;
  discoveredAt: string | null;
  checkedAt: string;
  modelCount: number;
  routes: ServingRoute[];
  restrictedRouteIds?: string[];
}

export const INVENTORY_FRESHNESS_MS = 24 * 60 * 60 * 1000;

export function isCurrentRouteTariff(tariff: RouteTariff | null | undefined, now = Date.now()): boolean {
  return Boolean(typeof tariff?.version === 'string' && tariff.version.trim() &&
    typeof tariff.source === 'string' && tariff.source.trim() &&
    (tariff.expiresAt === undefined || (typeof tariff.expiresAt === 'string' && Date.parse(tariff.expiresAt) > now)));
}

/** One conservative projection for the draft UI and router admission. This is
 * not a reservation or settled usage. Round once, before converting to USD. */
export function projectRouteUsd(tariff: RouteTariff, promptTokens: number, projectedOutputTokens: number): number {
  const inputRate = Math.max(tariff.inputPerMillion, tariff.cachedReadPerMillion ?? 0, tariff.cachedWritePerMillion ?? 0);
  const outputRate = Math.max(tariff.outputPerMillion, tariff.reasoningPerMillion ?? 0);
  const micros = promptTokens * inputRate + projectedOutputTokens * outputRate + (tariff.requestUsd ?? 0) * 1_000_000;
  return Math.ceil(micros) / 1_000_000;
}

export function isCurrentInventory(inventory: ProviderInventory | null | undefined, now = Date.now()): inventory is ProviderInventory {
  if (inventory?.status !== 'verified' || !inventory.discoveredAt) return false;
  const age = now - Date.parse(inventory.discoveredAt);
  return age >= 0 && age <= INVENTORY_FRESHNESS_MS;
}
