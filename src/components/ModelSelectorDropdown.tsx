// ModelSelectorDropdown.tsx — Routing / debate vs model override (tabbed), layout prefs persisted

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { isHistoricModel } from '../../supabase/functions/_shared/model_lifecycle';
import type { GeminiFlashThinkingLevel, RouterModel } from '../types';
import {
  MODEL_EXTENDED_ORDER,
  MODEL_HIGHLIGHTS,
  MODEL_ORDER,
  formatModelPriceLabel,
  getCatalogEntry,
} from '../modelCatalog';
import {
  PROVIDER_PLUGIN_ORDER,
  PROVIDER_PLUGINS,
  filterVisibleModels,
  providerForModel,
  type ProviderId,
} from '../providerRegistry';
import { DEBATE_SELECTIONS, type DebateSelection } from '../debateMode';
import {
  complexityScoreRoutingHint,
  ROUTING_SCORE_GATE_LEGEND,
} from '../routingThresholds';

const LS_GROUP = 'prismatix.modelSelector.groupByProvider';
const LS_TAB = 'prismatix.modelSelector.activeTab';

type SelectorTab = 'routing' | 'models';

function readStoredGroupByProvider(): boolean {
  try {
    const v = localStorage.getItem(LS_GROUP);
    if (v === 'flat') return false;
    return true;
  } catch {
    return true;
  }
}

function readStoredTab(): SelectorTab {
  try {
    const v = localStorage.getItem(LS_TAB);
    return v === 'models' ? 'models' : 'routing';
  } catch {
    return 'routing';
  }
}

import type { ModelPickerPreferencesHook } from '../hooks/useModelPickerPreferences';
import { supportsFlashThinking, type ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import { filterAccountRoutes, routeIdentity, routeRates } from './accountRouteDisplay';

interface ModelSelectorDropdownProps {
  currentModel: RouterModel;
  currentComplexity: number;
  manualModelOverride: string | null;
  routes?: ServingRoute[];
  geminiFlashThinkingLevel: GeminiFlashThinkingLevel;
  debateSelection: DebateSelection;
  sendValidationError: string | null;
  enabledProviders: ReadonlySet<ProviderId>;
  preferences: ModelPickerPreferencesHook;
  onModelSelect: (model: string) => void;
  onClearOverride: () => void;
  onGeminiThinkingChange: (level: GeminiFlashThinkingLevel) => void;
  onDebateChange: (selection: DebateSelection) => void;
  onClearValidationError: () => void;
  onOpenProviderSettings: () => void;
  onClose?: () => void;
}

export const ModelSelectorDropdown: React.FC<ModelSelectorDropdownProps> = ({
  currentModel,
  currentComplexity,
  manualModelOverride,
  routes: accountRoutes,
  geminiFlashThinkingLevel,
  debateSelection,
  sendValidationError,
  enabledProviders,
  preferences,
  onModelSelect,
  onClearOverride,
  onGeminiThinkingChange,
  onDebateChange,
  onClearValidationError,
  onOpenProviderSettings,
  onClose,
}) => {
  const accountCatalog = accountRoutes !== undefined;
  const routes = accountRoutes ?? [];
  const [activeTab, setActiveTab] = useState<SelectorTab>(() =>
    sendValidationError ? 'routing' : readStoredTab(),
  );
  const [showAllOverrides, setShowAllOverrides] = useState(false);
  const [groupByProvider, setGroupByProvider] = useState(readStoredGroupByProvider);
  const [modelSearch, setModelSearch] = useState('');
  const [showHistoric, setShowHistoric] = useState(false);
  const query = modelSearch.trim().toLowerCase();
  const matchingRoutes = filterAccountRoutes(routes, query, preferences.hiddenModels);
  const routeGroups = groupByProvider
    ? PROVIDER_PLUGIN_ORDER.map((provider) => ({
        heading: PROVIDER_PLUGINS[provider].label,
        items: matchingRoutes.filter((route) => route.provider === provider),
      })).filter(({ items }) => items.length > 0)
    : [{
        heading: 'By output price',
        items: [...matchingRoutes].sort((a, b) =>
          a.tariff.outputPerMillion - b.tariff.outputPerMillion || a.name.localeCompare(b.name)),
      }];
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const selectedRoute = routes.find((route) => route.id === manualModelOverride);
  const selectedCatalogModel = !accountCatalog && manualModelOverride && MODEL_ORDER.includes(manualModelOverride as RouterModel)
    ? manualModelOverride as RouterModel
    : null;
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    menuRef.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!sendValidationError) return;
    setActiveTab('routing');
    try {
      localStorage.setItem(LS_TAB, 'routing');
    } catch {
      /* ignore */
    }
  }, [sendValidationError]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_GROUP, groupByProvider ? 'grouped' : 'flat');
    } catch {
      /* ignore */
    }
  }, [groupByProvider]);

  const setTab = (tab: SelectorTab) => {
    setActiveTab(tab);
    try {
      localStorage.setItem(LS_TAB, tab);
    } catch {
      /* ignore */
    }
  };

  const { hiddenModels } = preferences;

  // Only models whose provider is enabled and not hidden by user (unless searched) are selectable.
  const visibleOrder = useMemo(
    () =>
      filterVisibleModels(MODEL_ORDER, { enabledProviders })
        .filter((id) => !isHistoricModel(id))
        .filter((id) => modelSearch.trim() || !hiddenModels.includes(id)),
    [enabledProviders, hiddenModels, modelSearch],
  );
  const visibleHighlights = useMemo(
    () =>
      filterVisibleModels(MODEL_HIGHLIGHTS, { enabledProviders })
        .filter((id) => modelSearch.trim() || !hiddenModels.includes(id)),
    [enabledProviders, hiddenModels, modelSearch],
  );
  const historicModels = useMemo(
    () => filterVisibleModels(MODEL_ORDER, { enabledProviders }).filter(isHistoricModel),
    [enabledProviders],
  );
  const filteredHistoricModels = historicModels.filter((id) => {
    const model = getCatalogEntry(id);
    return `${model.shortName} ${model.description} ${id}`.toLowerCase()
      .includes(modelSearch.trim().toLowerCase());
  });

  const extendedIncludesSelection = useMemo(
    () => filterVisibleModels(MODEL_EXTENDED_ORDER, { enabledProviders })
      .filter((id) => !isHistoricModel(id)).includes(currentModel),
    [enabledProviders, currentModel],
  );

  const hasMoreThanHighlights = visibleOrder.length > visibleHighlights.length;

  const visibleOverrideKeys = useMemo(() => {
    if (showAllOverrides || extendedIncludesSelection) {
      return visibleOrder;
    }
    return visibleHighlights;
  }, [showAllOverrides, extendedIncludesSelection, visibleOrder, visibleHighlights]);

  const filteredOverrideKeys = useMemo(() => {
    const available = modelSearch.trim() ? visibleOrder : visibleOverrideKeys;
    const query = modelSearch.trim().toLocaleLowerCase();
    if (!query) return available;
    return available.filter((id) => {
      const model = getCatalogEntry(id);
      const providerId = providerForModel(id);
      const providerLabel = providerId === 'other' ? '' : PROVIDER_PLUGINS[providerId].label;
      return `${model.shortName} ${model.description} ${providerLabel} ${id}`
        .toLocaleLowerCase()
        .includes(query);
    });
  }, [modelSearch, visibleOrder, visibleOverrideKeys]);

  const modelsByProvider = useMemo(() => {
    const keySet = new Set(filteredOverrideKeys);
    return PROVIDER_PLUGIN_ORDER.map((provider) => ({
      provider,
      label: PROVIDER_PLUGINS[provider].label,
      models: visibleOrder.filter(
        (id) => keySet.has(id) && providerForModel(id) === provider,
      ),
    })).filter((g) => g.models.length > 0);
  }, [filteredOverrideKeys, visibleOrder]);

  const renderModelButton = (key: RouterModel) => {
    const config = getCatalogEntry(key);
    return (
      <button
        key={key}
        type='button'
        className={`model-option ${currentModel === key ? 'is-current' : ''} ${
          manualModelOverride === key ? 'manual' : ''
        }`}
        aria-pressed={manualModelOverride === key}
        onClick={() => onModelSelect(key)}
      >
        <span className='option-icon' aria-hidden='true'>{config.icon}</span>
        <div className='option-info'>
          <span className='option-name'>{config.shortName}</span>
          <span className='option-desc'>{config.description}</span>
          <span className='option-price'>{formatModelPriceLabel(key)}</span>
        </div>
      </button>
    );
  };

  const routingHint = complexityScoreRoutingHint(currentComplexity);

  return (
    <div className='model-dropdown' ref={menuRef}>
      <div className='dropdown-header'>
        <span>Model &amp; routing</span>
        {onClose && <button type='button' className='popover-close' aria-label='Close model menu' onClick={onClose}>×</button>}
        {manualModelOverride && (
          <button
            type='button'
            className='auto-mode-btn'
            onClick={onClearOverride}
          >
            Auto Mode
          </button>
        )}
      </div>

      <div className='model-dropdown-nav' role='tablist' aria-label='Model menu sections' onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 'routing' : e.key === 'End' ? 'models' : activeTab === 'routing' ? 'models' : 'routing';
        setTab(next);
        menuRef.current?.querySelector<HTMLElement>(`[data-selector-tab="${next}"]`)?.focus();
      }}>
        <button
          type='button'
          role='tab'
          id={`${menuId}-routing`}
          data-selector-tab='routing'
          aria-controls={`${menuId}-panel`}
          tabIndex={activeTab === 'routing' ? 0 : -1}
          aria-selected={activeTab === 'routing'}
          className={`model-dropdown-tab ${activeTab === 'routing' ? 'active' : ''}`}
          onClick={() => setTab('routing')}
        >
          Routing & debate
        </button>
        <button
          type='button'
          role='tab'
          id={`${menuId}-models`}
          data-selector-tab='models'
          aria-controls={`${menuId}-panel`}
          tabIndex={activeTab === 'models' ? 0 : -1}
          aria-selected={activeTab === 'models'}
          className={`model-dropdown-tab ${activeTab === 'models' ? 'active' : ''}`}
          onClick={() => setTab('models')}
        >
          Models
        </button>
      </div>

      {activeTab === 'routing' && (
        <div className='model-dropdown-panel' role='tabpanel' id={`${menuId}-panel`} aria-labelledby={`${menuId}-routing`}>
          <div className='dropdown-section-title'>Routing intelligence</div>
          <div className='dropdown-options-grid'>
            <div className='complexity-status-item'>
              <div className='status-header'>
                <span className='status-label'>Current task complexity</span>
                <span className='complexity-value'>{currentComplexity}</span>
              </div>
              <div className='complexity-bar'>
                <div
                  className='complexity-fill'
                  style={{ width: `${currentComplexity}%` }}
                />
              </div>
              <span className='routing-logic-hint'>{routingHint}</span>
              <span className='routing-logic-legend'>{ROUTING_SCORE_GATE_LEGEND}</span>
            </div>

            <div className='dropdown-divider' />

            <div className='dropdown-controls-row'>
              {(!accountCatalog || supportsFlashThinking(selectedRoute)) && (
                <div
                  className='thinking-toggle-container'
                  title='Applies when a Gemini Flash family model is selected'
                >
                  <span className='thinking-toggle-label'>Flash thinking</span>
                  <div className='thinking-toggle-buttons'>
                    <button
                      type='button'
                      className={`thinking-toggle-button ${
                        geminiFlashThinkingLevel === 'low' ? 'active' : ''
                      }`}
                      onClick={() => onGeminiThinkingChange('low')}
                      aria-pressed={geminiFlashThinkingLevel === 'low'}
                    >
                      Low
                    </button>
                    <button
                      type='button'
                      className={`thinking-toggle-button ${
                        geminiFlashThinkingLevel === 'high' ? 'active' : ''
                      }`}
                      onClick={() => onGeminiThinkingChange('high')}
                      aria-pressed={geminiFlashThinkingLevel === 'high'}
                    >
                      High
                    </button>
                  </div>
                </div>
              )}
              <div className='debate-toggle-container' title='Debate routing mode'>
                <span className='debate-toggle-label'>Debate mode</span>
                <select
                  className='debate-select'
                  value={debateSelection}
                  onChange={(e) => {
                    onDebateChange(e.target.value as DebateSelection);
                    if (sendValidationError) onClearValidationError();
                  }}
                >
                  {DEBATE_SELECTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {sendValidationError && (
              <div className='model-dropdown-validation-wrap'>
                <div className='model-dropdown-validation' role='status'>
                  {sendValidationError}
                </div>
                <p className='model-dropdown-validation-footnote'>
                  Same guidance appears above the send box.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'models' && (
        <div className='model-dropdown-panel' role='tabpanel' id={`${menuId}-panel`} aria-labelledby={`${menuId}-models`}>
          <div className='dropdown-section-title model-override-section-head'>
            <span>Choose a model</span>
            <div
              className='model-override-layout-toggle'
              role='group'
              aria-label='Override list layout'
            >
              <button
                type='button'
                className={groupByProvider ? 'active' : ''}
                aria-pressed={groupByProvider}
                onClick={() => setGroupByProvider(true)}
                title='Organize models under provider headings'
              >
                By provider
              </button>
              <button
                type='button'
                className={!groupByProvider ? 'active' : ''}
                aria-pressed={!groupByProvider}
                onClick={() => setGroupByProvider(false)}
                title='Models are listed from lower to higher output price'
              >
                {accountCatalog ? 'By price' : 'Model order'}
              </button>
            </div>
          </div>

          <label className='model-search-label'>
            <span>Search models</span>
            <input
              className='model-search-input'
              type='search'
              value={modelSearch}
              onChange={(event) => setModelSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && modelSearch) {
                  event.preventDefault();
                  event.stopPropagation();
                  setModelSearch('');
                }
              }}
              placeholder='Name, provider, or capability'
              autoComplete='off'
            />
          </label>
          <p className='model-selection-hint' aria-live='polite'>
            {manualModelOverride
              ? `Manual model: ${selectedRoute?.name ?? (selectedCatalogModel ? getCatalogEntry(selectedCatalogModel).shortName : manualModelOverride)}`
              : accountCatalog ? 'Automatic routing selects a model when you send.'
              : `Automatic routing · currently using ${getCatalogEntry(currentModel).shortName}`}
          </p>
          {selectedCatalogModel && isHistoricModel(selectedCatalogModel) && !showHistoric && (
            <div aria-label='Selected historic model'>{renderModelButton(selectedCatalogModel)}</div>
          )}

          <div className='model-options-scroll'>
            {matchingRoutes.length > 0 && (
              <div className='model-options model-options--grouped'>
                {routeGroups.map(({ heading, items }) => (
                  <div key={heading} className='model-provider-group'>
                    <div className='model-provider-heading'>{heading}</div>
                    <div className='model-provider-models'>
                      {items.map((route) => (
                        <button key={route.id} type='button' className={`model-option ${manualModelOverride === route.id ? 'manual' : ''}`} aria-pressed={manualModelOverride === route.id} onClick={() => onModelSelect(route.id)}>
                          <div className='option-info'>
                            <span className='option-name'>{route.name}</span>
                            <span className='option-desc'>{routeIdentity(route)}</span>
                            <span className='option-price'>{routeRates(route)}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {accountCatalog && matchingRoutes.length === 0 && (
              <p className='model-search-empty' role='status'>
                {query ? 'No connected routes match your search.' : routes.length
                  ? 'Your models are hidden. Search for a model or change visibility in Provider Settings.'
                  : 'Connect a provider with qualified models to choose a route.'}
              </p>
            )}
            {!accountCatalog && (filteredOverrideKeys.length === 0 ? (
              <p className='model-search-empty' role='status'>No models match “{modelSearch}”.</p>
            ) : groupByProvider ? (
              <div className='model-options model-options--grouped'>
                {modelsByProvider.map(({ provider, label, models }) => (
                  <div key={provider} className='model-provider-group'>
                    <div className='model-provider-heading'>{label}</div>
                    <div className='model-provider-models'>
                      {models.map((key) => renderModelButton(key))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className='model-options'>
                {filteredOverrideKeys.map((key) => renderModelButton(key))}
              </div>
            ))}
          </div>

          {!accountCatalog && !modelSearch.trim() && !showAllOverrides && !extendedIncludesSelection && hasMoreThanHighlights && (
            <button
              type='button'
              className='model-override-expand'
              onClick={() => setShowAllOverrides(true)}
            >
              Show all models ({visibleOrder.length})
            </button>
          )}
          {!accountCatalog && !modelSearch.trim() && showAllOverrides && !extendedIncludesSelection && hasMoreThanHighlights && (
            <button
              type='button'
              className='model-override-expand'
              onClick={() => setShowAllOverrides(false)}
            >
              Show fewer models
            </button>
          )}

          {!accountCatalog && historicModels.length > 0 && (
            <section aria-label='Historic model catalog'>
              <button type='button' className='model-override-expand'
                aria-expanded={showHistoric} onClick={() => setShowHistoric((value) => !value)}>
                Historic models ({historicModels.length})
              </button>
              {showHistoric && (
                <div className='model-options'>
                  <p>Older models are available for manual selection only.</p>
                  {filteredHistoricModels.map(renderModelButton)}
                </div>
              )}
            </section>
          )}

          <button
            type='button'
            className='model-override-expand provider-settings-open'
            onClick={onOpenProviderSettings}
          >
            Enable more providers…
          </button>
        </div>
      )}
    </div>
  );
};
