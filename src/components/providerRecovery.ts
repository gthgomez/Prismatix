import type { ProviderState } from '../types';

export function hasRejectedKey(provider: ProviderState) {
  return provider.hasKey && (provider.status === 'invalid_revoked' || provider.inventoryStatus === 'invalid_revoked');
}

function issueKind(provider: ProviderState) {
  if (!provider.hasKey) return 'missing';
  if (hasRejectedKey(provider)) return 'rejected';
  if (!(provider.userEnabled ?? provider.enabled)) return 'disabled';
  if (provider.status === 'restricted' || provider.inventoryStatus === 'restricted') return 'restricted';
  if (provider.status === 'unavailable' || provider.inventoryStatus === 'unavailable') return 'unavailable';
  if (provider.id !== 'brave' && (!provider.enabled || provider.qualifiedModelCount === 0)) return 'empty';
  return null;
}

// A failed search connection cannot be the reason chat setup is blocked.
export function providerNeedingRepair(providers: readonly ProviderState[]): ProviderState | undefined {
  const candidates = providers.filter((provider) => provider.id !== 'brave' && provider.hasKey);
  return candidates.find(hasRejectedKey)
    ?? candidates.find((provider) => (provider.userEnabled ?? provider.enabled) && issueKind(provider))
    ?? candidates.find((provider) => issueKind(provider));
}

export function providerIssueTitle(provider: ProviderState): string {
  const { label } = provider;
  switch (issueKind(provider)) {
    case 'rejected': return `${label} rejected this saved key`;
    case 'disabled': return `${label} is saved but turned off`;
    case 'restricted': return `${label} access is restricted`;
    case 'unavailable': return `${label} could not be verified`;
    case 'empty': return `${label} has no ready models`;
    case 'missing': return `Connect ${label}`;
    default: return `${label} is connected`;
  }
}

export function providerRepairStep(provider: ProviderState): string {
  switch (issueKind(provider)) {
    case 'rejected': return 'Update it in Provider Settings.';
    case 'disabled': return 'Open Provider Settings to turn it on or choose another provider.';
    case 'restricted': return provider.id === 'opencode_go'
      ? 'Check your Go allowance and plan access, then refresh models in Provider Settings.'
      : 'Check your plan and key permissions, then refresh models in Provider Settings.';
    case 'unavailable': return 'Retry the connection in Provider Settings when online.';
    case 'empty': return 'Refresh models in Provider Settings to check access and pricing.';
    case 'missing': return 'Add a key in Provider Settings.';
    default: return '';
  }
}

export function providerIssue(provider: ProviderState): string {
  return `${providerIssueTitle(provider)}. ${providerRepairStep(provider)}`.trim();
}

export const PROVIDER_KEY_FORMAT = 'Use 8–512 printable ASCII characters without spaces.';

// Match the provider settings API's printable, non-whitespace key envelope.
// Matching the envelope does not establish that the provider accepts a key.
export function wellFormedProviderKey(value: string) {
  return /^[\x21-\x7E]{8,512}$/.test(value.trim());
}
