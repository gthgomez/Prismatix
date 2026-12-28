// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverProviderInventory } from '../../supabase/functions/_shared/provider_discovery';
import { dispatchServingRoute } from '../../supabase/functions/router/provider_stream';
import { createUsageTracker } from '../../supabase/functions/router/usage';
import { servingRouteFixture } from '../helpers/serving-route-fixtures';

const sessionId = '77777777-7777-4777-8777-777777777777';
const otherSession = '88888888-8888-4888-8888-888888888888';
const request = {
  route: servingRouteFixture('commandcode', 'example-model'),
  apiKey: 'isolated-fixture',
  sessionId,
  getEnv: () => undefined,
  messages: [{ role: 'user' as const, content: 'example request' }],
  images: [], outputCap: 128, signal: new AbortController().signal,
};
const session = (init: RequestInit | undefined) => new Headers(init?.headers).get('CommandCode-Session-Id');

afterEach(() => vi.unstubAllGlobals());

describe('provider contract boundaries', () => {
  it('keeps public Command Code model discovery unverified even with price-like metadata', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ id: 'example-model', pricing: { prompt: '0.000001', completion: '0.000002' } }],
    }));
    const inventory = await discoverProviderInventory('commandcode', request.apiKey, { fetchFn });
    expect(inventory).toMatchObject({ status: 'unverified', discoveredAt: null, routes: [] });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0]![0])).toBe('https://api.commandcode.ai/provider/v1/models');
  });

  it('uses an opaque stable conversation session on the official Command Code chat endpoint and never retries a denied request', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status: 403 }));
    for (const id of [sessionId, sessionId, otherSession]) {
      const result = await dispatchServingRoute({ ...request, sessionId: id, fetchFn });
      expect(result.response.status).toBe(403);
    }
    expect(fetchFn).toHaveBeenCalledTimes(3);
    const ids = fetchFn.mock.calls.map(([url, init]) => {
      expect(String(url)).toBe('https://api.commandcode.ai/provider/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBe(request.signal);
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ model: 'example-model', stream: true, stream_options: { include_usage: true } });
      const outbound = JSON.stringify([Object.fromEntries(new Headers(init?.headers)), body]);
      expect(outbound).not.toContain(sessionId);
      expect(outbound).not.toContain(otherSession);
      return session(init);
    });
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(ids[2]);
  });

  it('rejects missing and malformed sessions or an unexpected destination before any chat dispatch', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('outbound trap'));
    for (const id of [undefined, '', 'not-a-conversation', 'fake\r\nheader']) {
      await expect(dispatchServingRoute({ ...request, sessionId: id, fetchFn })).rejects.toThrow('commandcode_session');
    }
    const getEnv = (key: string) => key === 'SUPABASE_URL' ? 'http://127.0.0.1:54321' : 'http://127.0.0.1:8899';
    await expect(dispatchServingRoute({ ...request, getEnv, fetchFn })).rejects.toThrow('commandcode_session');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('cancels before dispatch and propagates an in-flight abort without retry', async () => {
    const controller = new AbortController();
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('cancellation did not reach the transport');
    });
    const payload = { ...request, signal: controller.signal, fetchFn };
    await expect(dispatchServingRoute(payload)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(dispatchServingRoute(payload)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([['opencode', ''], ['opencode_go', 'go/']] as const)('isolates %s from the other funding path and reports absent usage', async (provider, prefix) => {
    const route = servingRouteFixture(provider, 'example-model');
    route.tariff.billing = provider === 'opencode_go' ? 'subscription_allowance' : 'prepaid_credits';
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }));
    const response = await dispatchServingRoute({ ...request, route, fetchFn });
    expect(response.response.status).toBe(401);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(`https://opencode.ai/inference/${prefix}openai/v1/chat/completions`);
    expect(session(init)).toBeNull();
    expect(createUsageTracker(provider, route.protocol).usage()).toBeNull();
  });

  it('exercises the failing transport trap without making an external call', async () => {
    const trap = vi.fn<typeof fetch>().mockRejectedValue(new Error('outbound trap'));
    vi.stubGlobal('fetch', trap);
    await expect(dispatchServingRoute({ ...request, route: servingRouteFixture('openai') })).rejects.toThrow('outbound trap');
    expect(trap).toHaveBeenCalledTimes(1);
    trap.mockClear();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }));
    await dispatchServingRoute({ ...request, fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(trap).not.toHaveBeenCalled();
  });
});
