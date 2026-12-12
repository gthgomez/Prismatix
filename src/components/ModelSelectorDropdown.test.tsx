import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCatalogEntry, MODEL_ORDER } from '../modelCatalog';
import { servingRouteFixture } from '../../tests/helpers/serving-route-fixtures';
import { PROVIDER_PLUGIN_ORDER, type ProviderId } from '../providerRegistry';
import type { RouterModel } from '../types';
import { ModelSelectorDropdown } from './ModelSelectorDropdown';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function renderInto(container: HTMLElement, ui: ReactNode): Root {
  const root = createRoot(container);
  act(() => root.render(ui));
  return root;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  act(() => input.dispatchEvent(new Event('input', { bubbles: true })));
}

function makeProps(overrides: Partial<React.ComponentProps<typeof ModelSelectorDropdown>> = {}) {
  return {
    currentModel: MODEL_ORDER[0] as RouterModel,
    currentComplexity: 30,
    manualModelOverride: null,
    geminiFlashThinkingLevel: 'low' as const,
    debateSelection: 'off' as const,
    sendValidationError: null,
    enabledProviders: new Set<ProviderId>(PROVIDER_PLUGIN_ORDER),
    preferences: {
      favoriteModels: ['claude-haiku-5-5' as const, 'gemini-3.8-flash' as const],
      hiddenModels: [],
      activeProviderFilter: 'all' as const,
      toggleFavorite: vi.fn(),
      toggleModelVisibility: vi.fn(),
      setModelVisible: vi.fn(),
      setProviderFilter: vi.fn(),
      isFavorite: vi.fn(() => true),
      isModelHidden: vi.fn(() => false),
    },
    onModelSelect: vi.fn(),
    onClearOverride: vi.fn(),
    onGeminiThinkingChange: vi.fn(),
    onDebateChange: vi.fn(),
    onClearValidationError: vi.fn(),
    onOpenProviderSettings: vi.fn(),
    ...overrides,
  };
}

describe('ModelSelectorDropdown', () => {
  const roots: Root[] = [];
  afterEach(() => {
    roots.splice(0).forEach((root) => act(() => root.unmount()));
    localStorage.clear();
  });
  it('supports arrow-key tab navigation and an explicit close action', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const onClose = vi.fn();
    roots.push(renderInto(container, <ModelSelectorDropdown {...makeProps({ onClose })} />));
    const tabs = container.querySelectorAll<HTMLButtonElement>('[role=tab]');
    tabs[0]!.focus();
    act(() => tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[1]);
    expect(container.querySelector('[role=tabpanel]')?.getAttribute('aria-labelledby')).toBe(tabs[1]!.id);
    const close = container.querySelector<HTMLButtonElement>('[aria-label="Close model menu"]');
    expect(close).not.toBeNull();
    act(() => close!.click());
    expect(onClose).toHaveBeenCalledOnce();
    act(() => tabs[1]!.click());
    const search = container.querySelector<HTMLInputElement>('.model-search-input')!;
    setInputValue(search, 'luna');
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(search.value).toBe('');
    expect(onClose).toHaveBeenCalledOnce();
    container.remove();
  });

  it('offers Flash thinking only for the account route that accepts it', () => {
    localStorage.setItem('prismatix.modelSelector.activeTab', 'routing');
    const container = document.createElement('div');
    document.body.append(container);
    const native = servingRouteFixture('google', 'gemini-2.5-flash');
    const gateway = servingRouteFixture('openrouter', native.upstreamId);
    const props = makeProps({ routes: [gateway, native], manualModelOverride: gateway.id });
    const root = renderInto(container, <ModelSelectorDropdown {...props} />);
    roots.push(root);
    expect(container.querySelector('.thinking-toggle-container')).toBeNull();
    act(() => root.render(<ModelSelectorDropdown {...props} manualModelOverride={native.id} />));
    const buttons = container.querySelectorAll<HTMLButtonElement>('.thinking-toggle-button');
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');
    act(() => buttons[1]!.click());
    expect(props.onGeminiThinkingChange).toHaveBeenCalledWith('high');
    container.remove();
  });

  it('groups verified routes by provider and sorts by output price on request', () => {
    localStorage.setItem('prismatix.modelSelector.activeTab', 'models');
    localStorage.setItem('prismatix.modelSelector.groupByProvider', 'grouped');
    const container = document.createElement('div');
    document.body.append(container);
    const high = servingRouteFixture('openai', 'direct-model');
    const low = servingRouteFixture('openrouter', 'google/flash');
    low.tariff.outputPerMillion = 0.5;
    const props = makeProps({ routes: [high, low] });
    roots.push(renderInto(container, <ModelSelectorDropdown {...props} />));
    expect(container.querySelectorAll('.model-provider-heading')).toHaveLength(2);
    const price = container.querySelectorAll<HTMLButtonElement>('.model-override-layout-toggle button')[1]!;
    act(() => price.click());
    expect(price.getAttribute('aria-pressed')).toBe('true');
    const first = container.querySelector<HTMLButtonElement>('.model-option')!;
    expect(first.textContent).toContain('openrouter:google/flash');
    expect(first.textContent).toContain('$2 input · $0.5 output per 1M tokens');
    act(() => first.click());
    expect(props.onModelSelect).toHaveBeenCalledWith(low.id);
    container.remove();
  });

  it('offers exact account routes without listing unrelated catalog models', () => {
    const container = document.createElement('div');
    document.body.append(container);
    roots.push(renderInto(container, <ModelSelectorDropdown {...makeProps({ routes: [{
      id: 'openai:gpt-4.1', provider: 'openai', upstreamId: 'gpt-4.1', canonicalId: 'gpt-4.1',
      developer: 'OpenAI', name: 'GPT-4.1 (OpenAI)', protocol: 'responses', contextWindow: 1000,
      maxOutputTokens: 100, supportsImages: true, supportsTools: true, supportsReasoning: false,
      tariff: { version: 'test', source: 'test', inputPerMillion: 1, outputPerMillion: 2, billing: 'pay_as_you_go' },
    }] })} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-selector-tab="models"]')!.click());
    expect(container.textContent).toContain('GPT-4.1 (OpenAI)');
    expect(container.textContent).toContain('openai:gpt-4.1');
    container.remove();
  });

  it('keeps historic models collapsed until requested and selects them only manually', () => {
    localStorage.setItem('prismatix.modelSelector.activeTab', 'models');
    const props = makeProps({ currentModel: 'deepseek-v4-1-flash' });
    const container = document.createElement('div');
    roots.push(renderInto(container, <ModelSelectorDropdown {...props} />));
    expect(container.textContent).not.toContain('Gemini 2.5 Flash');
    const historicToggle = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.startsWith('Historic models'))!;
    act(() => historicToggle.click());
    const historicModel = Array.from(container.querySelectorAll('.model-option'))
      .find((button) => button.textContent?.includes('Gemini 2.5 Flash')) as HTMLButtonElement;
    expect(historicModel).toBeDefined();
    act(() => historicModel.click());
    expect(props.onModelSelect).toHaveBeenCalledWith('gemini-2.5-flash');
    expect(props.onClearOverride).not.toHaveBeenCalled();
  });

  it('filters searchable models and reports an empty result', () => {
    localStorage.setItem('prismatix.modelSelector.activeTab', 'models');
    const container = document.createElement('div');
    roots.push(renderInto(container, <ModelSelectorDropdown {...makeProps()} />));

    const search = container.querySelector<HTMLInputElement>('.model-search-input')!;
    expect(container.querySelectorAll('.model-option').length).toBeGreaterThan(0);
    const matchingModel = 'deepseek-v4-1-flash' as RouterModel;
    setInputValue(search, getCatalogEntry(matchingModel).shortName);
    expect(
      Array.from(container.querySelectorAll('.model-option')).some((option) =>
        option.textContent?.includes(getCatalogEntry(matchingModel).shortName),
      ),
    ).toBe(true);
    setInputValue(search, 'no-model-can-match-this');
    expect(container.querySelectorAll('.model-option')).toHaveLength(0);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('No models match');
  });

  it('explains automatic routing and marks an explicit override as selected', () => {
    localStorage.setItem('prismatix.modelSelector.activeTab', 'models');
    const model = MODEL_ORDER[0] as RouterModel;
    const container = document.createElement('div');
    const automaticRoot = renderInto(container, <ModelSelectorDropdown {...makeProps({ currentModel: model })} />);
    roots.push(automaticRoot);
    expect(container.textContent).toContain('Automatic routing · currently using');
    act(() => automaticRoot.unmount());
    roots.splice(roots.indexOf(automaticRoot), 1);

    roots.push(
      renderInto(
        container,
        <ModelSelectorDropdown {...makeProps({ currentModel: model, manualModelOverride: model })} />,
      ),
    );
    expect(container.textContent).toContain('Manual model:');
    expect(container.querySelector<HTMLButtonElement>('.model-option[aria-pressed="true"]'))
      .not.toBeNull();
  });
});
