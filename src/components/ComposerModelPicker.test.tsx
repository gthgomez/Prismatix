// src/components/ComposerModelPicker.test.tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ComposerModelPicker, type ComposerModelPickerProps } from './ComposerModelPicker';
import * as accountRouteDisplay from './accountRouteDisplay';
import { servingRouteFixture } from '../../tests/helpers/serving-route-fixtures';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('ComposerModelPicker component', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    container.remove();
    root = null;
    vi.restoreAllMocks();
  });

  const mockPreferences = {
    favoriteModels: ['claude-haiku-5-5' as const, 'gemini-3.8-flash' as const],
    hiddenModels: [],
    activeProviderFilter: 'all' as const,
    toggleFavorite: vi.fn(),
    toggleModelVisibility: vi.fn(),
    setModelVisible: vi.fn(),
    setProviderFilter: vi.fn(),
    isFavorite: vi.fn((m) => ['claude-haiku-5-5', 'gemini-3.8-flash'].includes(m)),
    isModelHidden: vi.fn(() => false),
  };

  const defaultProps: ComposerModelPickerProps = {
    currentModel: 'gemini-3.8-flash',
    manualModelOverride: null,
    enabledProviders: new Set(['opencode']),
    preferences: mockPreferences,
    onModelSelect: vi.fn(),
    onClearOverride: vi.fn(),
    onOpenProviderSettings: vi.fn(),
  };

  const sampleRoutes = (count: number) => Array.from({ length: count }, (_, i) =>
    servingRouteFixture('openrouter', 'example/model-' + String(i).padStart(4, '0')));
  const trigger = () => container.querySelector<HTMLButtonElement>('.composer-model-pill')!;
  const options = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.composer-account-route'));
  const search = () => document.querySelector<HTMLInputElement>('.composer-model-search-input')!;
  const typeQuery = (query: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), query);
    search().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const arrow = (target: HTMLElement, key: string) => act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

  it('shows every small-catalog route with exact identity and rates and excludes expired pricing', () => {
    root = createRoot(container);
    const routes = sampleRoutes(21);
    routes[20]!.tariff.expiresAt = '2000-01-01T00:00:00Z';
    act(() => root!.render(<ComposerModelPicker {...defaultProps} routes={routes} />));
    act(() => trigger().click());
    expect(options()).toHaveLength(20);
    expect(options()[0]?.textContent).toContain(routes[0]!.id);
    expect(options()[0]?.textContent).toContain('$2 input');
    expect(options()[0]?.textContent).toContain('$10 output per 1M tokens');
    expect(document.querySelector('.composer-route-pages')).toBeNull();
    typeQuery('model-0020');
    expect(options()).toHaveLength(0);
    expect(document.querySelector('.composer-model-empty')?.textContent).toContain('No connected routes');
  });

  it('filters only an open catalog and finds the exact final route across all pages', () => {
    const filter = vi.spyOn(accountRouteDisplay, 'filterAccountRoutes');
    root = createRoot(container);
    const routes = sampleRoutes(1000);
    const selectRoute = vi.fn();
    const view = <ComposerModelPicker {...defaultProps} routes={routes} onModelSelect={selectRoute} />;
    act(() => root!.render(view));
    expect(filter).not.toHaveBeenCalled();
    act(() => trigger().click());
    expect(options()).toHaveLength(24);
    expect(document.querySelector('.composer-route-pages')?.textContent).toContain('1–24 of 1,000');
    typeQuery(routes[999]!.id);
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain(routes[999]!.id);
    arrow(search(), 'ArrowDown');
    expect(document.activeElement).toBe(options()[0]);
    act(() => options()[0]!.click());
    expect(selectRoute).toHaveBeenCalledExactlyOnceWith(routes[999]!.id);
    expect(document.querySelector('.composer-model-popover')).toBeNull();
    filter.mockClear();
    act(() => root!.render(<ComposerModelPicker {...defaultProps} routes={[...routes]} />));
    expect(filter).not.toHaveBeenCalled();
  });

  it('pages by button and keyboard, resets after filtering, and opens on the selected route', () => {
    root = createRoot(container);
    const routes = sampleRoutes(54);
    const last = routes[53]!.id;
    const render = (activeProviderFilter: 'openrouter' | 'all') => act(() => root!.render(
      <ComposerModelPicker {...defaultProps} routes={routes} manualModelOverride={last}
        enabledProviders={new Set(['openrouter'])} preferences={{ ...mockPreferences, activeProviderFilter }} />,
    ));
    render('all');
    act(() => trigger().click());
    const selected = document.querySelector<HTMLButtonElement>('.composer-account-route[aria-selected=true]');
    expect(selected?.textContent).toContain(last);
    const previous = document.querySelector<HTMLButtonElement>('[aria-label="Previous model page"]')!;
    act(() => previous.click());
    expect(options()[0]?.textContent).toContain(routes[24]!.id);
    arrow(options()[0]!, 'ArrowUp');
    expect(document.activeElement?.textContent).toContain(routes[23]!.id);
    arrow(options()[23]!, 'ArrowDown');
    expect(document.activeElement?.textContent).toContain(routes[24]!.id);
    typeQuery('example');
    expect(options()[0]?.textContent).toContain(routes[0]!.id);
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Next model page"]')!.click());
    expect(options()[0]?.textContent).toContain(routes[24]!.id);
    render('openrouter');
    expect(options()[0]?.textContent).toContain(routes[0]!.id);
    expect(options()[0]?.getAttribute('aria-posinset')).toBe('1');
    expect(options()[0]?.getAttribute('aria-setsize')).toBe('54');
  });

  it('renders in Auto mode with trigger pill', () => {
    root = createRoot(container);
    act(() => {
      root!.render(<ComposerModelPicker {...defaultProps} />);
    });

    const pill = container.querySelector<HTMLButtonElement>('.composer-model-pill')!;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain('Auto Router');
    expect(pill.textContent).toContain('Auto');
  });

  it('honors hidden and pinned models without inventing account routes', () => {
    root = createRoot(container);
    const hidden = servingRouteFixture('google', 'gemini-3.8-flash');
    const pinned = servingRouteFixture('openai', 'gpt-6-sol');
    const other = servingRouteFixture('openrouter', 'example/model');
    const preferences: ComposerModelPickerProps['preferences'] = {
      ...mockPreferences, hiddenModels: ['gemini-3.8-flash'], favoriteModels: ['gpt-6-sol'],
    };
    act(() => root!.render(<ComposerModelPicker {...defaultProps} preferences={preferences} routes={[other, hidden, pinned]} />));
    act(() => container.querySelector<HTMLButtonElement>('.composer-model-pill')!.click());
    const options = document.querySelectorAll('.composer-account-route');
    expect(options).toHaveLength(2);
    expect(options[0]?.textContent).toContain(pinned.id);
    const input = document.querySelector<HTMLInputElement>('.composer-model-search-input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'gemini');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelectorAll('.composer-account-route')).toHaveLength(1);
    expect(document.querySelector('.composer-account-route')?.textContent).toContain(hidden.id);
  });

  it('shows exact account route IDs in its model list', () => {
    root = createRoot(container);
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 412 });
    act(() => root!.render(<ComposerModelPicker {...defaultProps} routes={[{
      id: 'openai:gpt-4.1', provider: 'openai', upstreamId: 'gpt-4.1', canonicalId: 'gpt-4.1',
      developer: 'OpenAI', name: 'GPT-4.1 (OpenAI)', protocol: 'responses', contextWindow: 1000,
      maxOutputTokens: 100, supportsImages: true, supportsTools: true, supportsReasoning: false,
      tariff: { version: 'test', source: 'test', inputPerMillion: 1, outputPerMillion: 2, billing: 'pay_as_you_go' },
    }]} />));
    act(() => container.querySelector<HTMLButtonElement>('.composer-model-pill')!.click());
    expect(document.body.querySelector<HTMLElement>('.composer-model-popover')?.style.getPropertyValue('--popover-width')).toBe('380px');
    expect(document.body.textContent).toContain('GPT-4.1 (OpenAI)');
    expect(document.body.textContent).toContain('openai:gpt-4.1');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  });

  it('renders in Manual mode with model name and clear button', () => {
    const onClearOverride = vi.fn();
    root = createRoot(container);
    act(() => {
      root!.render(
        <ComposerModelPicker
          {...defaultProps}
          manualModelOverride='claude-haiku-5-5'
          onClearOverride={onClearOverride}
        />,
      );
    });

    const pill = container.querySelector<HTMLButtonElement>('.composer-model-pill')!;
    expect(pill.textContent).toContain('Haiku 5.5');
    expect(pill.textContent).toContain('Manual');

    const clearBtn = container.querySelector<HTMLButtonElement>('.composer-pill-clear-btn')!;
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn.click();
    });
    expect(onClearOverride).toHaveBeenCalled();
  });

  it('opens portal popover when trigger pill is clicked', () => {
    root = createRoot(container);
    act(() => {
      root!.render(<ComposerModelPicker {...defaultProps} />);
    });

    const pill = container.querySelector<HTMLButtonElement>('.composer-model-pill')!;
    act(() => {
      pill.click();
    });

    const popover = document.querySelector('.composer-model-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Routing Intelligence');
    expect(popover?.textContent).toContain('Prismatix Smart Router');
  });

  it('allows model selection and favorite toggling from popover list', () => {
    const onModelSelect = vi.fn();
    root = createRoot(container);
    act(() => {
      root!.render(
        <ComposerModelPicker
          {...defaultProps}
          onModelSelect={onModelSelect}
        />,
      );
    });

    const pill = container.querySelector<HTMLButtonElement>('.composer-model-pill')!;
    act(() => {
      pill.click();
    });

    const modelSelectBtn = document.querySelector<HTMLButtonElement>(
      '.composer-model-item .composer-model-item-btn',
    )!;
    expect(modelSelectBtn).not.toBeNull();
    act(() => {
      modelSelectBtn.click();
    });
    expect(onModelSelect).toHaveBeenCalled();

    // Reopen popover and test star pin button
    act(() => {
      pill.click();
    });
    const starBtn = document.querySelector<HTMLButtonElement>('.composer-model-fav-btn')!;
    expect(starBtn).not.toBeNull();
    act(() => {
      starBtn.click();
    });
    expect(mockPreferences.toggleFavorite).toHaveBeenCalled();
  });
});
