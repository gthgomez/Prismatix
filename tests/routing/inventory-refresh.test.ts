import { describe, expect, it, vi } from 'vitest';
import { discoverProviderInventory, normalizeProviderModels } from '../../supabase/functions/_shared/provider_discovery.ts';

const metadata = new Map([['future-model', { cost: { input: 1, output: 2 } }]]);
const anthropic = {
  id: 'future-model', display_name: 'Future model', max_input_tokens: 8192, max_tokens: 1024,
  capabilities: { thinking: { supported: true } },
};
const google = {
  name: 'models/future-model', inputTokenLimit: 4096, outputTokenLimit: 512, thinking: true,
  supportedGenerationMethods: ['generateContent'],
};
const pages = (...responses: Response[]) => vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
  const next = responses.shift();
  if (!next) throw new Error('Unexpected request');
  return next;
});

describe('account inventory refresh', () => {
  it('uses Anthropic cursors, limits, display names and capabilities on later pages', async () => {
    const fetchFn = pages(
      Response.json({ data: [{ id: 'ignored' }], has_more: true, last_id: 'ignored' }),
      Response.json({ data: [anthropic], has_more: false }),
    );
    const inventory = await discoverProviderInventory('anthropic', 'fixture', { fetchFn, publicMetadata: metadata });
    expect(inventory).toMatchObject({ modelCount: 2, status: 'verified', routes: [{
      id: 'anthropic:future-model', name: 'Future model', contextWindow: 8192,
      maxOutputTokens: 1024, supportsReasoning: true, supportsImages: false,
    }] });
    expect(fetchFn.mock.calls[1]?.[0]).toBe('https://api.anthropic.com/v1/models?after_id=ignored');
  });

  it('keeps opaque Google page tokens intact and only uses authorized IDs', async () => {
    const token = 'A+B/=&more';
    const fetchFn = pages(
      Response.json({ models: [{ name: 'models/ignored' }], nextPageToken: token }),
      Response.json({ models: [google] }),
    );
    const result = await discoverProviderInventory('google', 'fixture', { fetchFn, publicMetadata: metadata });
    expect(result).toMatchObject({ modelCount: 2, status: 'verified', routes: [{
      upstreamId: 'future-model', supportsReasoning: true, tariff: { inputPerMillion: 1, outputPerMillion: 2 },
    }] });
    const next = new URL(String(fetchFn.mock.calls[1]?.[0]));
    expect([...next.searchParams]).toEqual([['pageToken', token]]);
    expect(next.origin).toBe('https://generativelanguage.googleapis.com');
    expect(fetchFn.mock.calls[1]?.[1]?.signal).toBe(fetchFn.mock.calls[0]?.[1]?.signal);
  });

  it.each([401, 403, 429, 503])('discards the partial snapshot after HTTP %s', async status => {
    const fetchFn = pages(Response.json({ models: [google], nextPageToken: 'next' }), new Response(null, { status }));
    const result = await discoverProviderInventory('google', 'fixture', { fetchFn, publicMetadata: metadata });
    expect(result).toMatchObject({ discoveredAt: null, modelCount: 0, routes: [],
      status: status === 401 ? 'invalid_revoked' : status === 403 ? 'restricted' : 'unavailable' });
  });

  it('rejects cursor loops and invalid pagination rather than caching a partial snapshot', async () => {
    const page = { models: [google], nextPageToken: 'same' };
    const fetchFn = pages(Response.json(page), Response.json(page));
    const result = await discoverProviderInventory('google', 'fixture', { fetchFn, publicMetadata: metadata });
    expect(result.status).toBe('unavailable');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    for (const bad of [{ has_more: true }, { has_more: 'no' }]) {
      const malformed = pages(Response.json({ data: [anthropic], ...bad }));
      expect((await discoverProviderInventory('anthropic', 'fixture', { fetchFn: malformed })).status).toBe('unavailable');
    }
  });

  it('ignores public-only entries, missing prices and incompatible methods', () => {
    expect(normalizeProviderModels('google', { models: [] }, metadata)).toEqual([]);
    expect(normalizeProviderModels('google', { models: [google] })).toEqual([]);
    expect(normalizeProviderModels('google', { models: [{ ...google, supportedGenerationMethods: ['embedContent'] }] }, metadata)).toEqual([]);
  });
});

describe('published direct cards', () => {
  it('routes exact newly listed flat-rate IDs and honors both expiry bounds', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
      const list = () => normalizeProviderModels('google', {
        models: [{ ...google, name: 'models/gemini-4-neon' }],
      }, new Map([['gemini-4-neon', { cost: { input: 0, output: 0 } }]]));
      const claude = () => normalizeProviderModels('anthropic', {
        data: [{ ...anthropic, id: 'claude-fable-5-2' }],
      });
      expect(list()).toMatchObject([{ protocol: 'google_generate_content', upstreamId: 'gemini-4-neon',
        tariff: { inputPerMillion: 3, outputPerMillion: 15, expiresAt: '2027-01-12T00:00:00.000Z' } }]);
      expect(claude()).toMatchObject([{ protocol: 'anthropic_messages', upstreamId: 'claude-fable-5-2',
        tariff: { inputPerMillion: 8, outputPerMillion: 40, expiresAt: '2027-02-16T00:00:00.000Z' } }]);
      vi.setSystemTime(new Date('2027-01-12T00:00:00Z'));
      expect(list()).toEqual([]);
      vi.setSystemTime(new Date('2027-02-16T00:00:00Z'));
      expect(claude()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not flatten known tiered direct pricing using public metadata', () => {
    const id = 'gpt-6.3-astra';
    const price = { cost: { input: 8, output: 40 }, limit: { context: 1050000, output: 128000 },
      modalities: { input: ['text'], output: ['text'] } };
    expect(normalizeProviderModels('openai', { data: [{ id }] }, new Map([[id,price]]))).toEqual([]);
  });
});

it('bounds legacy flat OpenAI estimates even if metadata advertises more context', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
    const list = () => normalizeProviderModels('openai', { data: [
      { id: 'gpt-6.2-sol', context_window: 1050000 }, { id: 'gpt-6.2-astra', context_window: 32000 },
    ] });
    expect(list().map(r => r.contextWindow).sort((a,b) => a-b)).toEqual([32000,272000]);
    vi.setSystemTime(new Date('2027-02-17T00:00:00Z'));
    expect(list()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

describe('OpenRouter spend and inventory bounds', () => {
  const base = { prompt: '0.000001', completion: '0.000004', input_cache_read: '0.0000001' };
  const row = { id: 'fixture/chat', context_length: 500000, max_completion_tokens: 4096, pricing: base };
  const list = (pricing: Record<string, unknown>, context_length = row.context_length) =>
    normalizeProviderModels('openrouter', {data: [{...row, context_length, pricing: {...base, ...pricing}}]});

  it('respects the first prompt surcharge boundary and smaller provider limits', () => {
    const overrides = [272000, 100000].map(min_prompt_tokens => ({
      min_prompt_tokens, prompt: '0.000002', completion: '0.000008',
    }));
    expect(list({overrides})).toMatchObject([{contextWindow: 99999, tariff: {inputPerMillion: 1, outputPerMillion: 4}}]);
    expect(list({overrides},8192)).toMatchObject([{contextWindow: 8192}]);
    expect(list({overrides: [{min_prompt_tokens: 128, prompt: '0.000002'}]})).toEqual([]);
  });

  it('retains the full base ceiling across cheaper weekend and overnight rates', () => {
    const overrides = [
      {utc_days:['saturday','sunday'], prompt:'0.0000005', completion:'0.000002'},
      {utc_start:1500, utc_end:100, input_cache_read:'0.00000005'},
    ];
    expect(list({overrides})).toMatchObject([{contextWindow: 500000, tariff: {inputPerMillion: 1, outputPerMillion: 4}}]);
  });

  it('rejects unrepresentable or malformed prices without confusing zero and absence', () => {
    for (const key of ['request','prompt','completion','input_cache_read','input_cache_write','internal_reasoning','input_cache_write_1h']) {
      for (const bad of [null, -1, 'unknown', '1e304', '1e-800']) expect(list({[key]:bad})).toEqual([]);
      expect(list({[key]:'0'})).toHaveLength(1);
    }
    for (const overrides of [null,{},[null],[{}],[{trigger:1,prompt:'0'}],[{min_prompt_tokens:-1,prompt:'0'}],
      [{min_prompt_tokens:256,prompt:null}],[{utc_start:25,completion:0}],[{utc_days:[],prompt:0}],
      [{utc_start:100,utc_end:200,completion:'0.000009'}],[{utc_days:['sunday'],request:0.01}]]) {
      expect(list({overrides})).toEqual([]);
    }
  });

  it('rejects partial account listings without following a provider-supplied URL', async () => {
    for (const extra of [{links:{next:'https://example.invalid'}},{total_count:2},{has_more:true},{links:[]}]) {
      const payload = {data:[row], ...extra};
      const fetchFn = pages(Response.json({}),Response.json(payload));
      const result = await discoverProviderInventory('openrouter','fixture',{fetchFn});
      expect(result).toMatchObject({status:'unavailable',routes:[],discoveredAt:null});
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(normalizeProviderModels('openrouter',payload)).toEqual([]);
    }
    expect(normalizeProviderModels('openrouter',{data:[row],total_count:1,links:{next:null}})).toHaveLength(1);
  });
});
