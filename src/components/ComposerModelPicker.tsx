// src/components/ComposerModelPicker.tsx
// Compact model selector pill for ChatInputComposer with rich popover for
// auto-routing, favorites, provider filtering, and direct provider settings link.

import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GeminiFlashThinkingLevel, RouterModel } from '../types';
import {
  formatModelPriceLabel,
  getCatalogEntry,
} from '../modelCatalog';
import {
  PROVIDER_PLUGIN_ORDER,
  PROVIDER_PLUGINS,
  hasOpenRouterRoute,
  providerForModel,
  type ProviderId,
} from '../providerRegistry';
import { useModelCatalogFilter } from '../hooks/useModelCatalogFilter';
import type { ModelPickerPreferencesHook } from '../hooks/useModelPickerPreferences';
import type { DebateSelection } from '../debateMode';
import { supportsFlashThinking, type ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import { filterAccountRoutes, isPinnedRoute, routeIdentity, routeRates } from './accountRouteDisplay';
import '../styles/ComposerModelPicker.css';

const ROUTES_PER_PAGE = 24;
const inactiveCatalog = { enabledProviders: new Set<ProviderId>(), hiddenModels: [], favoriteModels: [] };

export interface ComposerModelPickerProps {
  currentModel: RouterModel;
  manualModelOverride: string | null;
  routes?: ServingRoute[];
  enabledProviders: ReadonlySet<ProviderId>;
  preferences: ModelPickerPreferencesHook;
  inputRef?: React.RefObject<HTMLTextAreaElement>;
  geminiFlashThinkingLevel?: GeminiFlashThinkingLevel;
  debateSelection?: DebateSelection;
  onModelSelect: (model: string) => void;
  onClearOverride: () => void;
  onGeminiThinkingChange?: (level: GeminiFlashThinkingLevel) => void;
  onOpenProviderSettings: () => void;
  disabled?: boolean;
}

export const ComposerModelPicker: React.FC<ComposerModelPickerProps> = ({
  currentModel,
  manualModelOverride,
  routes: accountRoutes,
  enabledProviders,
  preferences,
  inputRef,
  geminiFlashThinkingLevel,
  debateSelection,
  onModelSelect,
  onClearOverride,
  onGeminiThinkingChange,
  onOpenProviderSettings,
  disabled = false,
}) => {
  const accountCatalog = accountRoutes !== undefined;
  const routes = accountRoutes ?? [];
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // Until the user browses, open on the page containing their selected route.
  const [requestedPage, setRequestedPage] = useState<number | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<{ bottom: number; left: number; width: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDialogElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);

  const dialogId = useId();

  const {
    favoriteModels,
    hiddenModels,
    activeProviderFilter,
    toggleFavorite,
    setProviderFilter,
    isFavorite,
  } = preferences;

  // If the active filter tab belongs to a provider that was disabled, fall back to 'all'
  const effectiveProviderFilter: ProviderId | 'all' =
    activeProviderFilter === 'all' || enabledProviders.has(activeProviderFilter)
      ? activeProviderFilter
      : 'all';

  const query = searchQuery.trim().toLowerCase();
  const matchingRoutes = useMemo(() => {
    if (!isOpen || !accountRoutes?.length) return [];
    // Filter the full account before paging. Stable partition keeps the original
    // order within each group and checks pinned aliases only once per route.
    const pinned: ServingRoute[] = [];
    const other: ServingRoute[] = [];
    for (const route of filterAccountRoutes(accountRoutes, query, hiddenModels)) {
      if (effectiveProviderFilter !== 'all' && route.provider !== effectiveProviderFilter) continue;
      (isPinnedRoute(route, favoriteModels) ? pinned : other).push(route);
    }
    return pinned.concat(other);
  }, [isOpen, accountRoutes, query, hiddenModels, effectiveProviderFilter, favoriteModels]);
  const selectedIndex = manualModelOverride && requestedPage === null
    ? matchingRoutes.findIndex(route => route.id === manualModelOverride)
    : -1;
  const pageCount = Math.ceil(matchingRoutes.length / ROUTES_PER_PAGE);
  const routePage = Math.max(0, Math.min(pageCount - 1, requestedPage ?? Math.floor(selectedIndex / ROUTES_PER_PAGE)));
  const start = routePage * ROUTES_PER_PAGE;
  const visibleRoutes = matchingRoutes.slice(start, start + ROUTES_PER_PAGE);
  // The automatic router remains a single option after all matching routes.
  const optionCount = matchingRoutes.length + (query ? 0 : 1);

  const {
    filteredModels,
    pinnedModels,
    groupedModels,
  } = useModelCatalogFilter(!isOpen || accountCatalog ? inactiveCatalog : {
    enabledProviders,
    hiddenModels,
    favoriteModels,
    searchQuery,
    providerFilter: effectiveProviderFilter,
  });

  // Calculate coordinates to anchor the popover dynamically right above the trigger
  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const next = {
      bottom: window.innerHeight - rect.top + 8,
      left: Math.max(12, Math.min(rect.left, window.innerWidth - 392)),
      width: Math.min(380, window.innerWidth - 24),
    };
    setPopoverCoords(prev => prev?.bottom === next.bottom && prev.left === next.left && prev.width === next.width ? prev : next);
  };

  const handleOpen = () => {
    if (disabled) return;
    // On mobile devices, blur active textarea to prevent virtual keyboard from pushing/obscuring popover
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      inputRef?.current?.blur();
    }
    updatePosition();
    setRequestedPage(null);
    setIsOpen(true);
  };

  const handleClose = () => {
    popoverRef.current?.close();
    pendingFocus.current = null;
    setIsOpen(false);
    setSearchQuery('');
    triggerRef.current?.focus({ preventScroll: true });
  };

  // Keep popover positioned on scroll/resize and textarea resizing
  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const onResize = () => updatePosition();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && triggerRef.current) {
      ro = new ResizeObserver(onResize);
      ro.observe(triggerRef.current);
      if (triggerRef.current.parentElement) {
        ro.observe(triggerRef.current.parentElement);
      }
    }

    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
      ro?.disconnect();
    };
  }, [isOpen]);

  // Use the browser's modal focus boundary, including when switching to settings.
  useEffect(() => {
    const dialog = popoverRef.current;
    if (!isOpen || !dialog) return;
    dialog.showModal();
    if (window.innerWidth > 768) searchInputRef.current?.focus();
    return () => dialog.close();
  }, [isOpen]);

  useLayoutEffect(() => { setRequestedPage(0); }, [effectiveProviderFilter]);

  const changeSearch = (value: string) => {
    setSearchQuery(value);
    setRequestedPage(0);
  };

  const focusOption = (index: number) => {
    const page = index === matchingRoutes.length ? routePage : Math.floor(index / ROUTES_PER_PAGE);
    if (page === routePage) {
      listRef.current?.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"]`)?.focus();
    } else {
      pendingFocus.current = index;
      setRequestedPage(page);
    }
  };

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !accountCatalog) return;
    list.scrollTop = 0;
    if (pendingFocus.current !== null) {
      list.querySelector<HTMLButtonElement>(`[aria-posinset="${pendingFocus.current + 1}"]`)?.focus();
      pendingFocus.current = null;
    }
  }, [isOpen, accountCatalog, routePage, query, effectiveProviderFilter]);

  useEffect(() => {
    if (isOpen && selectedIndex >= 0) {
      listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [isOpen, selectedIndex]);

  const activeRoute = useMemo(() => manualModelOverride
    ? accountRoutes?.find(route => route.id === manualModelOverride)
    : undefined, [accountRoutes, manualModelOverride]);
  const unavailable = accountCatalog && manualModelOverride && !activeRoute;
  const activeEntry = getCatalogEntry(activeRoute?.canonicalId ?? manualModelOverride ?? currentModel);
  const activeModelId = manualModelOverride ?? currentModel;
  const isGeminiFlashModel = accountCatalog
    ? supportsFlashThinking(activeRoute)
    : activeModelId.startsWith('gemini-') && activeModelId.includes('flash');

  // Available provider tabs: 'all' + enabled providers that have models
  const providerTabs = useMemo(() => {
    const list: Array<{ id: ProviderId | 'all'; label: string }> = [
      { id: 'all', label: 'All' },
    ];
    for (const p of PROVIDER_PLUGIN_ORDER) {
      if (enabledProviders.has(p)) {
        list.push({ id: p, label: PROVIDER_PLUGINS[p].label });
      }
    }
    return list;
  }, [enabledProviders]);

  const renderModelItem = (modelId: RouterModel, sectionKey: string) => {
    const config = getCatalogEntry(modelId);
    const isSelected = manualModelOverride === modelId;
    const isFav = isFavorite(modelId);
    const providerId = providerForModel(modelId);
    const viaOpenRouter =
      providerId !== 'other' &&
      providerId !== 'openrouter' &&
      !enabledProviders.has(providerId) &&
      enabledProviders.has('openrouter') &&
      hasOpenRouterRoute(modelId);

    return (
      <div
        key={`${sectionKey}-${modelId}`}
        className={`composer-model-item ${isSelected ? 'is-selected' : ''}`}
      >
        <button
          type='button'
          className='composer-model-item-btn'
          role='option'
          aria-selected={isSelected}
          onClick={() => {
            onModelSelect(modelId);
            handleClose();
          }}
        >
          <span className='composer-model-icon' aria-hidden='true'>
            {config.icon}
          </span>
          <div className='composer-model-details'>
            <div className='composer-model-title-row'>
              <span className='composer-model-name'>
                {config.shortName}
              </span>
              {viaOpenRouter && (
                <span className='composer-model-route-badge'>via OpenRouter</span>
              )}
            </div>
            <span className='composer-model-desc'>{config.description}</span>
            <span className='composer-model-rate'>{formatModelPriceLabel(modelId)}</span>
          </div>
        </button>

        <button
          type='button'
          className={`composer-model-fav-btn ${isFav ? 'is-fav' : ''}`}
          title={isFav ? 'Unpin from quick access' : 'Pin to quick access'}
          aria-label={isFav ? `Unpin ${config.shortName}` : `Pin ${config.shortName}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite(modelId);
          }}
        >
          {isFav ? '★' : '☆'}
        </button>
      </div>
    );
  };

  const popoverContent = isOpen && (
    <dialog
      ref={popoverRef}
      id={dialogId}
      className='composer-model-popover glass-surface'
      data-glass-variant='floating'
      data-glass-mode='glass'
      aria-label='Choose model or routing'
      onCancel={(event) => { event.preventDefault(); handleClose(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) handleClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          handleClose();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        if (!options.length) return;
        const index = options.indexOf(event.target as HTMLButtonElement);
        if (index === -1 && event.target !== searchInputRef.current) return;
        event.preventDefault();
        if (accountCatalog && matchingRoutes.length) {
          const down = event.key === 'ArrowDown';
          const position = Number(options[index]?.getAttribute('aria-posinset')) - 1;
          const next = index === -1
            ? (down ? start : optionCount - 1)
            : (position + (down ? 1 : -1) + optionCount) % optionCount;
          focusOption(next);
          return;
        }
        const next = event.key === 'ArrowDown' ? index + 1 : index <= 0 ? options.length - 1 : index - 1;
        options[next % options.length]?.focus();
      }}
      style={
        popoverCoords
          ? ({
              '--popover-bottom': `${popoverCoords.bottom}px`,
              '--popover-left': `${popoverCoords.left}px`,
              '--popover-width': `${popoverCoords.width}px`,
            } as React.CSSProperties)
          : undefined
      }
    >
      <div className='composer-model-popover-header'>
        <button type='button' className='composer-model-close' aria-label='Close model picker' onClick={handleClose}>
          ×
        </button>
        <div className='composer-model-search-box'>
          <span className='composer-model-search-icon' aria-hidden='true'>🔍</span>
          <input
            ref={searchInputRef}
            type='search'
            className='composer-model-search-input'
            placeholder='Search models'
            value={searchQuery}
            onChange={(e) => changeSearch(e.target.value)}
            aria-label='Search models'
            autoComplete='off'
          />
          {searchQuery && (
            <button
              type='button'
              className='composer-model-search-clear'
              onClick={() => { changeSearch(''); searchInputRef.current?.focus(); }}
              aria-label='Clear search'
            >
              ×
            </button>
          )}
        </div>
      </div>

      {/* Provider filter tags */}
      <div className='composer-model-provider-tabs' role='group' aria-label='Filter by provider'>
        {providerTabs.map((tab) => (
          <button
            key={tab.id}
            type='button'
            aria-pressed={effectiveProviderFilter === tab.id}
            className={`composer-provider-tab ${
              effectiveProviderFilter === tab.id ? 'is-active' : ''
            }`}
            onClick={() => setProviderFilter(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {pageCount > 1 && (
        <div className='composer-route-pages' role='group' aria-label='Model result pages'>
          <button type='button' aria-label='Previous model page' disabled={routePage === 0}
            aria-controls={`${dialogId}-options`} onClick={() => focusOption(start - ROUTES_PER_PAGE)}>
            <span aria-hidden='true'>‹</span>
          </button>
          <span role='status' aria-atomic='true'>
            {start + 1}–{start + visibleRoutes.length} of {matchingRoutes.length.toLocaleString()} routes
          </span>
          <button type='button' aria-label='Next model page' disabled={routePage === pageCount - 1}
            aria-controls={`${dialogId}-options`} onClick={() => focusOption(start + ROUTES_PER_PAGE)}>
            <span aria-hidden='true'>›</span>
          </button>
        </div>
      )}

      <div
        ref={listRef}
        id={`${dialogId}-options`}
        className='composer-model-scroll-area'
        role='listbox'
        aria-label='Available models'
      >
        {unavailable && (
          <div className='composer-model-empty' role='status'>
            {manualModelOverride} is unavailable for this request. Choose a compatible route or refresh models. No replacement was selected.
          </div>
        )}
        {matchingRoutes.length > 0 && (
          <div className='composer-model-section'>
            <div className='composer-model-section-title'>
              Verified account routes{pageCount === 1 && ` (${matchingRoutes.length})`}
            </div>
            <div className='composer-model-list'>
              {visibleRoutes.map((route, index) => (
                <button key={route.id} type='button' role='option' aria-selected={manualModelOverride === route.id}
                  aria-posinset={start + index + 1} aria-setsize={optionCount}
                  className='composer-model-item-btn composer-account-route'
                  onClick={() => { onModelSelect(route.id); handleClose(); }}>
                  <div className='composer-model-details'>
                    <div className='composer-model-title-row'>
                      <span className='composer-model-name'>{route.name}</span>
                      {isPinnedRoute(route, favoriteModels) && <span aria-label='Pinned' role='img'>★</span>}
                    </div>
                    <span className='composer-model-desc'>{routeIdentity(route)}</span>
                    <span className='composer-model-rate'>{routeRates(route)}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
        {/* Smart Auto-Routing Row */}
        {!searchQuery.trim() && (
          <div className='composer-model-section'>
            <div className='composer-model-section-title'>Routing Intelligence</div>
            <button
              type='button'
              role='option'
              aria-selected={!manualModelOverride}
              aria-posinset={accountCatalog ? optionCount : undefined}
              aria-setsize={accountCatalog ? optionCount : undefined}
              className={`composer-model-item-btn composer-auto-route-card ${
                !manualModelOverride ? 'is-selected' : ''
              }`}
              onClick={() => {
                onClearOverride();
                handleClose();
              }}
            >
              <span className='composer-model-icon' aria-hidden='true'>✨</span>
              <div className='composer-model-details'>
                <div className='composer-model-title-row'>
                  <span className='composer-model-name'>Prismatix Smart Router</span>
                  <span className='composer-model-auto-badge'>Auto</span>
                </div>
                <span className='composer-model-desc'>
                  Selects an eligible route when you send. Any enabled provider may bill for usage.
                </span>
              </div>
            </button>
          </div>
        )}

        {/* Pinned / Favorites */}
        {!accountCatalog && !searchQuery.trim() && pinnedModels.length > 0 && activeProviderFilter === 'all' && (
          <div className='composer-model-section'>
            <div className='composer-model-section-title'>Quick Access / Pinned</div>
            <div className='composer-model-list'>
              {pinnedModels.map((m) => renderModelItem(m, 'fav'))}
            </div>
          </div>
        )}

        {/* Grouped or Filtered Models */}
        {accountCatalog && matchingRoutes.length === 0 && (
          <div className='composer-model-empty' role='status'>
            {query ? 'No connected routes match your search.' : routes.length
              ? 'No visible models. Search by name or change your provider filter.'
              : 'No compatible routes. Check provider access and pricing in settings.'}
          </div>
        )}
        {!accountCatalog && (filteredModels.length === 0 ? (
          <div className='composer-model-empty' role='status'>
            No models match “{searchQuery}”.
          </div>
        ) : activeProviderFilter === 'all' && !searchQuery.trim() ? (
          groupedModels.map((group) => (
            <div key={group.provider} className='composer-model-section'>
              <div className='composer-model-section-title'>{group.label}</div>
              <div className='composer-model-list'>
                {group.models.map((m) => renderModelItem(m, group.provider))}
              </div>
            </div>
          ))
        ) : (
          <div className='composer-model-section'>
            <div className='composer-model-list'>
              {filteredModels.map((m) => renderModelItem(m, 'filtered'))}
            </div>
          </div>
        ))}
      </div>

      <div className='composer-model-popover-footer'>
        <button
          type='button'
          className='composer-model-footer-provider-btn'
          onClick={() => {
            handleClose();
            onOpenProviderSettings();
          }}
        >
          Manage Providers &amp; Keys…
        </button>
      </div>
    </dialog>
  );

  return (
    <div className='composer-model-picker-container'>
      {/* Trigger Pill */}
      <div className='composer-model-pill-wrapper'>
        <button
          ref={triggerRef}
          type='button'
          className={`composer-model-pill ${manualModelOverride ? 'is-manual' : 'is-auto'}`}
          onClick={() => (isOpen ? handleClose() : handleOpen())}
          aria-haspopup='dialog'
          aria-expanded={isOpen}
          aria-controls={isOpen ? dialogId : undefined}
          title={
            manualModelOverride
              ? unavailable ? `Unavailable route: ${manualModelOverride}` : `Model locked to ${activeRoute?.name ?? activeEntry.name} (Click to switch)`
              : accountCatalog ? 'Automatic routing selects a model when you send.'
              : `Automatic routing active (Currently ${activeEntry.name})`
          }
          disabled={disabled}
        >
          <span className='composer-pill-icon' aria-hidden='true'>
            {manualModelOverride ? activeEntry.icon : '✨'}
          </span>
          <span className='composer-pill-label'>
            {debateSelection && debateSelection !== 'off' && (debateSelection === 'auto' ? 'Auto debate · ' : 'Debate · ')}
            {unavailable ? 'Route unavailable' : manualModelOverride ? activeRoute?.name ?? activeEntry.shortName : 'Auto Router'}
          </span>

          <span className={`composer-pill-badge ${manualModelOverride ? 'manual' : 'auto'}`}>
            {manualModelOverride ? 'Manual' : 'Auto'}
          </span>

          <span className={`composer-pill-chevron ${isOpen ? 'is-open' : ''}`} aria-hidden='true'>
            ▾
          </span>
        </button>

        {/* Snap-back to Auto Button when in Manual mode */}
        {manualModelOverride && (
          <button
            type='button'
            className='composer-pill-clear-btn'
            onClick={(e) => {
              e.stopPropagation();
              onClearOverride();
            }}
            title='Reset to Automatic Routing'
            aria-label='Reset to Automatic Routing'
          >
            ×
          </button>
        )}

        {/* Inline Gemini Thinking Toggle: applies strictly to Gemini Flash family models */}
        {isGeminiFlashModel && onGeminiThinkingChange && geminiFlashThinkingLevel && (
          <button
            type='button'
            className='composer-thinking-pill'
            title={`Flash Thinking: ${geminiFlashThinkingLevel} (Click to switch)`}
            aria-label={`Flash Thinking: ${geminiFlashThinkingLevel}`}
            onClick={() =>
              onGeminiThinkingChange(geminiFlashThinkingLevel === 'high' ? 'low' : 'high')
            }
          >
            🧠 {geminiFlashThinkingLevel === 'high' ? 'Think: High' : 'Think: Low'}
          </button>
        )}
      </div>

      {/* Render Popover via React Portal */}
      {typeof document !== 'undefined' && createPortal(popoverContent, document.body)}
    </div>
  );
};
