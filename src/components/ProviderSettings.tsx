// src/components/ProviderSettings.tsx
// Provider plug-ins modal: connect BYOK keys, toggle providers on/off, and pick
// a preferred gateway. Catalog preferences never confer account access.

import '../styles/ProviderSettings.css';
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProviderPlugins } from '../hooks/useProviderPlugins';
import { getProviderPlugin, isProviderId, type ProviderId } from '../providerRegistry';
import { MODEL_ORDER, formatModelPriceLabel, getCatalogEntry } from '../modelCatalog';
import { isHistoricModel } from '../../supabase/functions/_shared/model_lifecycle';
import type { ModelPickerPreferencesHook } from '../hooks/useModelPickerPreferences';
import { hasOpenRouterRoute, providerForModel } from '../providerRegistry';
import type { ProviderState } from '../types';
import { hasRejectedKey, providerIssueTitle, wellFormedProviderKey, PROVIDER_KEY_FORMAT } from './providerRecovery';
import { providerFunding, routeFunding } from './providerFunding';

interface ProviderSettingsProps {
  plugins: ProviderPlugins;
  preferences: ModelPickerPreferencesHook;
  initialProviderId?: ProviderId;
  onClose: () => void;
}

function inconclusiveVerificationMessage(provider: ProviderId): string {
  return provider === 'nvidia'
    ? 'A metadata verification check is not available in Prismatix for this provider.'
    : 'Verification was inconclusive.';
}

const sections = ['Needs attention', 'Enabled', 'Available'] as const;
function sectionIndex(provider: ProviderState): number {
  if (!provider.hasKey) return 2;
  if (hasRejectedKey(provider) || !provider.enabled || provider.userEnabled === false) return 0;
  return 1;
}

function inventoryNote(provider: ProviderState, count: number, outdated: boolean): string {
  if (!provider.hasKey) return provider.id === 'brave' ? '' : 'No verified model inventory. Connect a key to check available models.';
  if (provider.id === 'brave') return hasRejectedKey(provider) ? 'Replace the key to restore search.' : '';
  if (hasRejectedKey(provider)) return 'Replace the key below to restore access. Chat is blocked on this connection.';
  if (provider.status === 'restricted' || provider.inventoryStatus === 'restricted') {
    return provider.id === 'opencode_go'
      ? 'Check your Go allowance and plan access before refreshing models.'
      : 'Check API access and key permissions, then refresh models.';
  }
  if (provider.status === 'unavailable' || provider.inventoryStatus === 'unavailable') {
    return 'Inventory is unavailable. Refresh models when online.';
  }
  if (provider.id === 'commandcode') return 'No verified account tariff is available in Prismatix.';
  if (outdated) return 'Inventory or pricing needs review. Refresh models before using affected routes.';
  if (count > 0) return provider.availableModelCount !== undefined
    ? `${count} of ${provider.availableModelCount} models ready for chat.`
    : `${count} ${count === 1 ? 'model' : 'models'} listed for chat.`;
  if (provider.inventoryStatus === 'verified') return 'No eligible routes. Refresh models to check access and pricing.';
  return 'No verified model inventory is available yet.';
}

export const ProviderSettings: React.FC<ProviderSettingsProps> = ({ plugins, preferences, initialProviderId, onClose }) => {
  const { providers, defaultProvider, loading, error, refresh } = plugins;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedModelsProvider, setExpandedModelsProvider] = useState<string | null>(null);
  const [showHistoricByProvider, setShowHistoricByProvider] = useState<Record<string, boolean>>({});
  const [noticeProvider, setNoticeProvider] = useState<string | null>(null);
  const [invalidDraft, setInvalidDraft] = useState<ProviderId | null>(null);
  const [repairTarget] = useState(initialProviderId);
  const focusedTarget = useRef(false);
  const titleId = useId();
  const panelRef = useRef<HTMLDialogElement>(null);

  const {
    toggleFavorite,
    setModelVisible,
    isFavorite,
    isModelHidden,
  } = preferences;

  // Resolve models associated with each provider:
  // - For direct providers: catalog models whose owner matches
  // - For openrouter: models that have an openrouter route
  const getModelsForProvider = (providerId: string, includeHistoric: boolean) => {
    return MODEL_ORDER.filter((modelId) => {
      const isHistoric = isHistoricModel(modelId);
      if (isHistoric && !includeHistoric) return false;

      if (providerId === 'openrouter') {
        return hasOpenRouterRoute(modelId);
      }
      return providerForModel(modelId) === providerId;
    });
  };

  useEffect(() => {
    const dialog = panelRef.current;
    const trigger = document.activeElement;
    if (!dialog) return;
    dialog.showModal();
    // Rotation and the on-screen keyboard can shrink a modal without
    // triggering another focus event. Keep the current field in reach.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !dialog.contains(active)
        || active.closest('.provider-settings-header')) return;
      const field = active.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const top = dialog.querySelector('.provider-settings-header')?.getBoundingClientRect().bottom ?? bounds.top;
      if (field.top < top || field.bottom > bounds.bottom) {
        active.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    });
    observer?.observe(dialog);
    return () => {
      observer?.disconnect();
      focusedTarget.current = false;
      dialog.close();
      if (trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected) {
        trigger.focus();
      }
      if (document.activeElement === document.body) {
        const fallback = trigger?.closest('.first-run-card, .provider-setup-state, .provider-readiness-banner')
          ? document.querySelector<HTMLElement>('textarea.chat-input')
          : trigger?.closest('.arctic-routing-panel')
          ? document.querySelector<HTMLElement>('.arctic-routing-toggle')
          : document.querySelector<HTMLElement>('.user-button');
        fallback?.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (!repairTarget || loading || focusedTarget.current) return;
    const card = panelRef.current?.querySelector<HTMLElement>(`[data-provider="${repairTarget}"]`);
    if (!card) return;
    focusedTarget.current = true;
    const rejected = providers.some((p) => p.id === repairTarget && hasRejectedKey(p));
    const control = (!rejected ? card.querySelector<HTMLElement>('.provider-switch:not(:checked):enabled') : null)
      ?? card.querySelector<HTMLElement>('.provider-key-input');
    control?.focus({ preventScroll: true });
    card.scrollIntoView?.({ block: 'nearest' });
    control?.scrollIntoView?.({ block: 'nearest' });
  }, [repairTarget, loading, providers]);

  const run = async (key: string, fn: () => Promise<boolean>): Promise<boolean> => {
    setBusy(key);
    setNoticeProvider(key.split(':')[1] ?? null);
    setInvalidDraft(null);
    setNotice(null);
    try {
      const ok = await fn();
      if (!ok) setNotice(key.startsWith('refresh:')
        ? 'Could not refresh models. Showing the last known inventory. Wait a moment before retrying.'
        : 'Could not confirm that change. Reload provider settings to check the result.');
      return ok;
    } catch {
      setNotice('That action could not be completed. Try again.');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const connect = (id: ProviderId) =>
    run(`connect:${id}`, async () => {
      const value = (drafts[id] ?? '').trim();
      if (!wellFormedProviderKey(value)) return false;
      const validation = await plugins.validateKey(id, value);
      if (validation.stale) return false;
      if (validation.status === 'invalid_revoked') {
        setInvalidDraft(id);
        setNotice('Key rejected. Check the replacement and try again. Nothing was saved.');
        return true;
      }
      const result = await plugins.setKey(id, value, validation);
      if (result.saved) {
        setNotice(result.verified
          ? `Key saved and verified. ${result.qualifiedModelCount === 1 ? '1 model is' : `${result.qualifiedModelCount} models are`} ready.`
          : result.inventoryStatus === 'invalid_revoked'
            ? 'Key saved, but rejected during model discovery. Replace the key to continue.'
          : id === 'brave'
            ? 'Search key saved. Search usage may count against your Brave quota.'
          : result.inventoryStatus === 'restricted'
            ? 'Key saved, but provider access is restricted. Review the provider account.'
            : result.inventoryStatus === 'unavailable'
              ? 'Key saved, but model discovery is unavailable. Refresh models to retry.'
              : result.inventoryStatus === 'verified' && result.qualifiedModelCount === 0
                ? 'Key saved, but the account has no compatible models for Prismatix yet.'
                : `Key saved. ${inconclusiveVerificationMessage(id)}`);
      }
      // Only clear the field on success so a failed save never discards the key.
      if (result.saved) setDrafts((prev) => ({ ...prev, [id]: '' }));
      return result.saved;
    });

  // Keep drafts and preferences outside the filtered list so narrowing the list
  // cannot discard edits. Only search public provider names, never key values.
  const visibleProviders = providers.filter((provider) => isProviderId(provider.id) &&
    (filter === 'all' || (filter === 'saved' ? provider.hasKey : !provider.hasKey)) &&
    provider.label.toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) => sectionIndex(a) - sectionIndex(b)
    || Number(b.id === repairTarget) - Number(a.id === repairTarget)
    || Number(b.id === 'openrouter') - Number(a.id === 'openrouter'));
  const noticeElement = notice && (
    <div className='provider-settings-notice' role='status' id={`${titleId}-notice`}>{notice}</div>
  );

  return createPortal(
    <dialog
      className='provider-settings'
      aria-labelledby={titleId}
      aria-modal='true'
      ref={panelRef}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
        // The native modal makes the page inert, but Tab can still leave
        // the document. Recompute the ends as cards expand or become busy.
        const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button, input, a[href], select, textarea, [tabindex]',
        )).filter((node) => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length);
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (!first || !last) return;
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className='provider-settings-header'>
        <h2 id={titleId}>Provider plug-ins</h2>
        <span id={`${titleId}-escape`} hidden>Press Escape to close this dialog.</span>
        <button
          type='button'
          className='provider-settings-close'
          onClick={onClose}
          aria-label='Close provider plug-ins'
          aria-describedby={`${titleId}-escape`}
        >
          Close
        </button>
      </div>

      <p className='provider-settings-intro'>
        Auto Router can use any eligible connection. A default breaks ties. Choose a specific model to control which account pays.
      </p>
      {plugins.autoPaused && (
        <div className='provider-settings-note provider-auto-paused' role='status'>
          <p>Auto Router is paused. Choose a specific model or resume to allow other enabled providers to bill for usage.</p>
          {plugins.autoPauseReason === 'storage' && (
            <p>Browser storage is unavailable. You may need to confirm this choice again after reloading.</p>
          )}
          <button type='button' className='provider-settings-close' onClick={plugins.resumeAuto}>
            Resume Auto Router
          </button>
        </div>
      )}

      {providers.length > 1 && (
        <div className='provider-filters' role='group' aria-label='Find a provider'>
          <input
            type='search'
            placeholder='Find a provider'
            aria-label='Search providers'
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <select value={filter} aria-label='Filter providers' onChange={(event) => setFilter(event.target.value)}>
            <option value='all'>All providers</option>
            <option value='saved'>Saved keys</option>
            <option value='new'>No key</option>
          </select>
        </div>
      )}
      {!loading && !error && providers.length > 0 && visibleProviders.length === 0 && (
        <div className='provider-settings-note' role='status'>
          No matching providers.{' '}
          <button type='button' className='provider-settings-close' onClick={() => { setFilter('all'); setQuery(''); }}>
            Clear filters
          </button>
        </div>
      )}
      {!loading && !error && providers.length === 0 && (
        <div className='provider-settings-note' role='status'>
          No connections listed.{' '}
          <button type='button' className='provider-settings-close' onClick={() => void refresh()}>Reload providers</button>
        </div>
      )}
      {loading && <div className='provider-settings-note' role='status'>Loading providers…</div>}
      {error && (
        <div className='provider-settings-error' role='alert'>
          {error === 'refresh_throttled' ? 'Please wait 30 seconds before refreshing models again.' : 'Provider settings could not be loaded.'}
          <button type='button' className='provider-settings-close' onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      )}
      {!visibleProviders.some((provider) => provider.id === noticeProvider) && noticeElement}

      <div className='provider-settings-list'>
        {visibleProviders.map((provider, index) => {
          const section = sectionIndex(provider);
          const previous = visibleProviders[index - 1];
          const plugin = getProviderPlugin(provider.id);
          const isServerManaged = plugin.keyKind === 'server';
          const canToggle = !isServerManaged && provider.hasKey;
          const userEnabled = provider.userEnabled ?? provider.enabled;
          const draft = drafts[provider.id] ?? '';
          const providerRoutes = plugins.routes.filter((route) => route.provider === provider.id);
          const note = inventoryNote(provider, providerRoutes.length, plugins.outdatedProviders?.has(provider.id) ?? false);
          const invalid = invalidDraft === provider.id;
          const malformedDraft = draft.length > 0 && !wellFormedProviderKey(draft);
          const refreshedAt = provider.hasKey && provider.lastSuccessfulRefresh && Date.parse(provider.lastSuccessfulRefresh);
          const noteId = `${titleId}-${provider.id}`;

          return (
            <React.Fragment key={provider.id}>
              {(!previous || sectionIndex(previous) !== section) && (
                <h3 className='provider-section-title'>{sections[section]}</h3>
              )}
            <div data-provider={provider.id} className='provider-card' role='group' aria-label={provider.label}>
              <div className='provider-card-head'>
                <div className='provider-card-title'>
                  <span className='provider-card-label'>{provider.label}</span>
                  {provider.defaultProvider && (
                    <span className='provider-badge provider-badge--default'>Default</span>
                  )}
                  {isServerManaged && (
                    <span className='provider-badge provider-badge--setup'>
                      Unavailable
                    </span>
                  )}
                </div>

                {!isServerManaged && (
                  <label className='provider-toggle'>
                    <input
                      type='checkbox'
                      className='provider-switch'
                      role='switch'
                      checked={userEnabled}
                      disabled={!canToggle || busy !== null}
                      aria-label={`Enable ${provider.label}`}
                      aria-describedby={noteId}
                      onChange={(e) =>
                        void run(`toggle:${provider.id}`, () =>
                          plugins.setEnabled(provider.id, e.target.checked),
                        )
                      }
                    />
                    <span>{!userEnabled ? 'Off' : provider.enabled ? 'On' : 'Use when ready'}</span>
                  </label>
                )}
              </div>

              {isServerManaged ? (
                <div className='provider-card-note needs-setup'>
                  This connection cannot be managed from your account.
                </div>
              ) : (
                <>
                  <div className={`provider-state-line ${hasRejectedKey(provider) ? 'is-error' : provider.enabled ? 'is-on' : 'is-off'}`} aria-live='polite'>
                    {!provider.hasKey ? 'Not configured'
                      : section === 0 ? providerIssueTitle(provider)
                      : plugins.verifiedProviders?.has(provider.id) ? 'Key verified this session' : 'Saved key · not checked this session'}
                  </div>
                  <div className='provider-card-note' id={noteId}>
                    {note && <span>{note} </span>}
                    <span className='provider-funding'>{providerFunding(provider.id)}</span>
                    {typeof refreshedAt === 'number' && Number.isFinite(refreshedAt) && (
                      <time dateTime={provider.lastSuccessfulRefresh ?? undefined}>
                        Last successful refresh {new Date(refreshedAt).toLocaleString()}.
                      </time>
                    )}
                  </div>
                  {provider.hasKey && providerRoutes.length > 0 && (
                    <ul className='provider-card-note provider-route-list' aria-label={`${provider.label} account models`} tabIndex={0}>
                      {providerRoutes.map((route) => (
                        <li key={route.id}>{route.name} · {route.upstreamId} · {routeFunding(route)}</li>
                      ))}
                    </ul>
                  )}
                  {provider.id === noticeProvider && noticeElement}
                  {malformedDraft && <span className='provider-card-note' id={`${noteId}-format`}>{PROVIDER_KEY_FORMAT}</span>}
                  <div className='provider-key-row'>
                    <input
                      type='password'
                      className='provider-key-input'
                      aria-label={plugin.keyLabel}
                      aria-invalid={invalid || malformedDraft}
                      aria-describedby={[`${noteId}`, invalid && `${titleId}-notice`, malformedDraft && `${noteId}-format`].filter(Boolean).join(' ')}
                      placeholder={
                        provider.hasKey
                          ? 'Saved ••••'
                          : plugin.keyPlaceholder
                      }
                      disabled={busy !== null}
                      value={draft}
                      onChange={(e) => {
                        if (noticeProvider === provider.id) setNotice(null);
                        if (invalid) setInvalidDraft(null);
                        setDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }));
                      }}
                      autoComplete='off'
                    />
                    <button
                      type='button'
                      className='provider-key-save'
                      disabled={busy !== null || malformedDraft || draft.trim() === ''}
                      onClick={() => void connect(provider.id)}
                    >
                      {busy === `connect:${provider.id}` ? 'Checking…' : provider.hasKey ? 'Update' : 'Connect'}
                    </button>
                    {(provider.hasKey || draft.trim().length >= 8) && (
                      <button
                        type='button'
                        className='provider-key-test'
                        disabled={busy !== null || malformedDraft || (provider.id === 'brave' && !userEnabled && draft.trim().length < 8)}
                        aria-label={`Test connection for ${provider.label}`}
                        onClick={() =>
                          void run(`test:${provider.id}`, async () => {
                            const res = await plugins.validateKey(provider.id, draft.trim() || undefined);
                            if (res.stale) return false;
                            if (draft.trim() && res.status === 'invalid_revoked') setInvalidDraft(provider.id);
                            setNotice(
                              `${provider.label}: ${
                                res.status === 'enabled'
                                  ? draft.trim() ? 'Draft key verified. Save it to use it.' : 'Saved key verified.'
                                  : res.status === 'invalid_revoked' ? 'Key rejected. Update the key and try again.'
                                  : res.status === 'unknown' ? inconclusiveVerificationMessage(provider.id)
                                  : 'Could not verify the key. Try again.'
                              }`,
                            );
                            return true;
                          })
                        }
                      >
                        {busy === `test:${provider.id}` ? 'Testing…' : 'Test'}
                      </button>
                    )}
                    {provider.hasKey && provider.id !== 'brave' && (
                      <button
                        type='button'
                        className='provider-key-test'
                        disabled={busy !== null}
                        onClick={() => void run(`refresh:${provider.id}`, () => plugins.refreshInventory(provider.id))}
                      >
                        {busy === `refresh:${provider.id}` ? 'Refreshing…' : 'Refresh models'}
                      </button>
                    )}
                    {provider.hasKey && (
                      <button
                        type='button'
                        className='provider-key-remove'
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`remove:${provider.id}`, () => plugins.removeKey(provider.id))
                        }
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </>
              )}

              {plugin.offeredByDefault && provider.enabled && (
                <button
                  type='button'
                  className='provider-set-default'
                  disabled={busy !== null || provider.defaultProvider || (plugin.keyKind !== 'server' && (!provider.enabled || provider.inventoryStatus !== 'verified' || (provider.qualifiedModelCount ?? 0) === 0))}
                  onClick={() =>
                    void run(`default:${provider.id}`, () => plugins.setDefault(provider.id))
                  }
                >
                  {provider.defaultProvider ? 'Default gateway' : 'Set as default'}
                </button>
              )}

              {/* Per-provider Model Management & Visibility */}
              {(() => {
                const showHistoric = !!showHistoricByProvider[provider.id];
                const providerModels = getModelsForProvider(provider.id, showHistoric);
                const allProviderModels = getModelsForProvider(provider.id, true);
                const hasHistoric = allProviderModels.length > getModelsForProvider(provider.id, false).length;

                if (allProviderModels.length === 0) return null;
                const isExpanded = expandedModelsProvider === provider.id;
                const activeCount = allProviderModels.filter((m) => !isModelHidden(m)).length;

                return (
                  <div className='provider-models-section'>
                    <button
                      type='button'
                      className='provider-models-toggle'
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedModelsProvider((curr) =>
                          curr === provider.id ? null : provider.id,
                        )
                      }
                    >
                      <span className='provider-models-toggle-title'>
                        Model preferences{provider.enabled ? ` (${activeCount} visible / ${allProviderModels.length} in catalog)` : ''}
                      </span>
                      <span className='provider-models-toggle-chevron' aria-hidden='true'>
                        {isExpanded ? '▴' : '▾'}
                      </span>
                    </button>

                    {isExpanded && (
                      <div className='provider-models-list' role='region' aria-label={`${provider.label} catalog preferences`}>
                        <p className='provider-models-help'>
                          These preferences apply when a model is available to your account.
                          Hidden models still appear in search and can be selected by Auto Router.
                        </p>

                        {providerModels.map((modelId) => {
                          const config = getCatalogEntry(modelId);
                          const visible = !isModelHidden(modelId);
                          const fav = isFavorite(modelId);
                          const historic = isHistoricModel(modelId);

                          return (
                            <div key={modelId} className='provider-model-item'>
                              <label className='provider-model-checkbox-label'>
                                <input
                                  type='checkbox'
                                  className='provider-model-checkbox'
                                  checked={visible}
                                  onChange={(e) => setModelVisible(modelId, e.target.checked)}
                                  aria-label={`Enable ${config.shortName}`}
                                />
                                <span className='provider-model-icon' aria-hidden='true'>
                                  {config.icon}
                                </span>
                                <div className='provider-model-item-info'>
                                  <span className='provider-model-name'>
                                    {config.shortName}
                                    {historic && <span className='provider-model-historic-badge'>Historic</span>}
                                  </span>
                                  <span className='provider-model-price'>
                                    {formatModelPriceLabel(modelId)}
                                  </span>
                                </div>
                              </label>

                              <button
                                type='button'
                                className={`provider-model-star ${fav ? 'is-favorite' : ''}`}
                                title={fav ? 'Remove from pinned models' : 'Pin model to quick access'}
                                aria-label={fav ? `Unpin ${config.shortName}` : `Pin ${config.shortName}`}
                                onClick={() => toggleFavorite(modelId)}
                              >
                                {fav ? '★' : '☆'}
                              </button>
                            </div>
                          );
                        })}

                        {hasHistoric && (
                          <button
                            type='button'
                            className='provider-models-historic-toggle'
                            onClick={() =>
                              setShowHistoricByProvider((prev) => ({
                                ...prev,
                                [provider.id]: !prev[provider.id],
                              }))
                            }
                          >
                            {showHistoric ? 'Hide older models' : `Show older models (${allProviderModels.length - getModelsForProvider(provider.id, false).length})`}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
            </React.Fragment>
          );
        })}
      </div>

      {defaultProvider && (
        <div className='provider-settings-footnote'>Default gateway: {getProviderPlugin(defaultProvider).label}</div>
      )}
    </dialog>,
    document.body,
  );
};
