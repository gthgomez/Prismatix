import { describe, expect, it, vi } from 'vitest';
import { normalizeProviderModels } from '../../supabase/functions/_shared/provider_discovery';
import { createProviderResolver, ProviderCredentialError } from '../../supabase/functions/router/provider_resolver';
import { selectAuthorizedRoute } from '../../supabase/functions/router/authorized_routing';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures';

vi.stubGlobal('Deno', { env: { get: () => undefined }, serve: () => undefined });
const { buildProviderStates } = await import('../../supabase/functions/provider-settings/index');

const embeddings = ['text-embedding-3-small', 'text-embedding-3-large', 'text-embedding-ada-002'];
const gatewayEmbedding = 'Qwen/Qwen3-Embedding-8B';
const chat = servingRouteFixture();
const options = {
  params: { userQuery: 'hello', currentSessionTokens: 0, platform: 'mobile' as const, history: [] },
  contextText: 'user: hello', imageCount: 0, additionalPromptTokens: 0, maximumCostUsd: 1,
};

describe('chat model eligibility', () => {
  it('keeps vector models out of discovery even with plausible text output metadata', () => {
    const ids = [...embeddings, 'fixture-chat'];
    const metadata = new Map(ids.map(id => [id, {
      id, modalities: { input: ['text'], output: ['text'] },
      limit: { context: 8191, output: 1536 }, cost: { input: 0.02, output: 0 },
    }]));
    const routes = normalizeProviderModels('openai', { data: ids.map(id => ({ id })) }, metadata);
    expect(routes.map(route => route.upstreamId)).toEqual(['fixture-chat']);
  });

  it('skips namespaced embedding models even on an OpenAI-compatible gateway', () => {
    const model = {
      id: gatewayEmbedding, architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      context_length: 8192, max_completion_tokens: 4096,
      pricing: { prompt: '0.00000001', completion: '0' },
    };
    const control = { ...model, id: 'vendor/chat' };
    const routes = normalizeProviderModels('openrouter', { data: [model, control] });
    expect(routes.map(route => route.upstreamId)).toEqual([control.id]);
  });

  it('does not advertise cached embedding-only connections as chat defaults', () => {
    const row = providerRow(servingRouteFixture('openai', embeddings[0]!));
    const state = buildProviderStates({ default_provider: 'openai', providers: [row] }, () => undefined);
    expect(state.routes).toEqual([]);
    expect(state.defaultProvider).toBeNull();
    expect(state.providers.find(p => p.id === 'openai')).toMatchObject({ enabled: false, qualifiedModelCount: 0 });
  });

  it.each([...embeddings, 'openai/text-embedding-3-small', gatewayEmbedding, 'alias'])(
    'rejects cached %s before key lookup and keeps the valid chat route',
    async model => {
      const vector = servingRouteFixture('openai', model);
      if (model === 'alias') vector.canonicalId = '  text-embedding-3-large  ';
      vector.tariff.inputPerMillion = 0.02;
      vector.tariff.outputPerMillion = 0;
      const row = providerRow(vector);
      row.inventory.routes.push(chat);
      row.inventory.modelCount = 2;
      const config = { default_provider: 'openai', providers: [row] };
      const fetchRouteKey = vi.fn(async () => 'fixture-key');
      const resolver = createProviderResolver(config, { globalEnabled: () => true, fetchRouteKey });
      const routes = resolver.eligibleRoutes();
      expect(selectAuthorizedRoute(routes, options)).toMatchObject({ ok: true, decision: { servingRoute: chat } });
      expect(selectAuthorizedRoute(routes, { ...options, manual: vector.id })).toMatchObject({ ok: false, code: 'route_unavailable' });
      expect(resolver.routeForTier(vector.canonicalId)).toBeUndefined();
      await expect(resolver.resolveKey('openai', vector)).rejects.toBeInstanceOf(ProviderCredentialError);
      expect(fetchRouteKey).not.toHaveBeenCalled();
      expect(buildProviderStates(config, () => undefined).routes).toEqual([chat]);
    },
  );
});
