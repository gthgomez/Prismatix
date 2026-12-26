import { describe, expect, it, vi } from 'vitest';
import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import { dispatchServingRoute, readDebateStage } from '../../supabase/functions/router/provider_stream.ts';
import { servingRouteFixture } from '../helpers/serving-route-fixtures.ts';
import { createNormalizedProxyStream } from '../../supabase/functions/router/sse_normalizer.ts';
import { createUsageTracker } from '../../supabase/functions/router/usage.ts';

const openAI: ServingRoute = {
  id: 'openai:gpt-6.2-sol', provider: 'openai', upstreamId: 'gpt-6.2-sol',
  canonicalId: 'gpt-6.2-sol', developer: 'OpenAI', name: 'GPT 6.2 Sol', protocol: 'responses',
  contextWindow: 1050000, maxOutputTokens: 128000, supportsImages: true, supportsTools: true, supportsReasoning: true,
  tariff: { version: 'test', source: 'fixture', inputPerMillion: 2, outputPerMillion: 10, billing: 'pay_as_you_go' },
};

const request = {
  route: openAI, apiKey: 'fixture-key', messages: [{ role: 'user' as const, content: 'hello' }],
  images: [{ data: 'AA==', mediaType: 'image/png' }], outputCap: 256,
  signal: new AbortController().signal, getEnv: () => undefined,
};

describe('serving protocol dispatch', () => {
  it.each([
    ['openai', { type: 'response.output_text.delta', delta: 'Approve.' },
      { type: 'response.completed' }, { type: 'response.incomplete' }],
    ['anthropic', { type: 'content_block_delta', delta: { text: 'Approve.' } },
      { type: 'message_stop' }, { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }],
    ['google', { candidates: [{ content: { parts: [{ text: 'Approve.' }] } }] },
      { candidates: [{ finishReason: 'STOP' }] }, { candidates: [{ finishReason: 'MAX_TOKENS' }] }],
    ['openrouter', { choices: [{ delta: { content: 'Approve.' } }] },
      { choices: [{ finish_reason: 'stop' }] }, { choices: [{ finish_reason: 'length' }] }],
  ] as const)('only credits a finished %s debate review, even past the local cap', async (provider, delta, end, limit) => {
    const route = servingRouteFixture(provider, 'fixture-model');
    const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\r\n\r\n';
    const read = async (suffix: string, cap = 100) => {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(frame(delta) + suffix));
      const upstream = await dispatchServingRoute({ ...request, route, images: [], fetchFn });
      return readDebateStage(upstream, route.protocol, request.signal, cap);
    };
    expect(await read(frame(end))).toBe('Approve.');
    expect(await read(frame(end), 8)).toBe('Approve.');
    expect(await read(frame(end), 5)).toBe('Appr…');
    expect(await read('')).toBe('');
    expect(await read('', 5)).toBe('');
    expect(await read(frame(limit) + frame(end))).toBe('');
    expect(await read('data: {broken\n\n' + frame(end))).toBe('');
    expect(await read(frame(end) + frame(delta))).toBe('');
    expect(await read('data: [DONE]\n\n')).toBe(provider === 'openrouter' ? 'Approve.' : '');
  });

  it('clips a long review without leaving an orphaned surrogate in the transcript', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      'data: {"type":"response.output_text.delta","delta":"Look 👀 here"}\n\n' +
      'data: {"type":"response.completed"}\n\n',
    ));
    const upstream = await dispatchServingRoute({ ...request, fetchFn });
    expect(await readDebateStage(upstream, 'responses', request.signal, 7)).toBe('Look …');
  });

  it('discards a partial review when cancelled while awaiting more data', async () => {
    const abort = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Yes"}\n\n'));
      },
    });
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream));
    const upstream = await dispatchServingRoute({ ...request, fetchFn });
    const answer = readDebateStage(upstream, 'responses', abort.signal, 100);
    await Promise.resolve();
    abort.abort();
    expect(await answer).toBe('');
  });

  it('sends GPT 6.2 to Responses with typed image input and extracts only answer deltas', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const result = await dispatchServingRoute({ ...request, fetchFn });
    const [url, options] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(options?.redirect).toBe('error');
    expect(JSON.parse(String(options?.body))).toEqual({
      model: 'gpt-6.2-sol', stream: true, max_output_tokens: 256, store: false,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }, { type: 'input_image', image_url: 'data:image/png;base64,AA==', detail: 'auto' }] }],
    });
    expect(result.extractDeltas({ type: 'response.output_text.delta', delta: 'yes' })).toEqual(['yes']);
    expect(result.extractDeltas({ type: 'response.reasoning_summary_text.delta', delta: 'private' })).toEqual([]);
  });
  it.each(['response.completed', 'response.incomplete'] as const)(
    'only finalizes Responses successfully for response.completed (%s)',
    async (terminalEvent) => {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'data: {"type":"response.output_text.delta","delta":"partial"}\n\n' +
        `data: ${JSON.stringify({ type: terminalEvent })}\n\n`,
      ));
      const result = await dispatchServingRoute({ ...request, fetchFn });
      const onComplete = vi.fn();
      const onError = vi.fn();
      const onDelta = vi.fn();
      const text = new Response(createNormalizedProxyStream({
        upstreamBody: result.response.body!,
        extractDeltas: result.extractDeltas,
        isComplete: result.isComplete,
        onDelta,
        onComplete,
        onError,
      })).text();

      if (terminalEvent === 'response.completed') {
        expect(await text).toContain('data: [DONE]');
        expect(onComplete).toHaveBeenCalledOnce();
        expect(onError).not.toHaveBeenCalled();
      } else {
        await expect(text).rejects.toThrow('provider_stream_incomplete');
        expect(onError).toHaveBeenCalledOnce();
        expect(onComplete).not.toHaveBeenCalled();
      }
      expect(onDelta).toHaveBeenCalledOnce();
      expect(onDelta).toHaveBeenCalledWith('partial');
    },
  );
  it('uses the Command Code product endpoint and bearer authentication for Messages', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    const route = { ...openAI, provider: 'commandcode' as const, protocol: 'anthropic_messages' as const, upstreamId: 'claude-sonnet-4-6' };
    await dispatchServingRoute({ ...request, route, fetchFn });
    const [url, options] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.commandcode.ai/provider/v1/messages');
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fixture-key');
    expect(JSON.parse(String(options?.body))).toMatchObject({ model: 'claude-sonnet-4-6', max_tokens: 256 });
  });
  it('does not send fixture credentials to a configured destination in a hosted stack', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const getEnv = (key: string) => key === 'SUPABASE_URL' ? 'https://hosted.supabase.co' : 'http://127.0.0.1:8899';
    await expect(dispatchServingRoute({ ...request, fetchFn, getEnv })).rejects.toThrow('provider_fixture_requires_local_stack');
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it.each(['response.completed', 'response.incomplete'])('normalizes Responses usage for %s', (type) => {
    const tracker = createUsageTracker('openai', 'responses');
    tracker.observe({ type, response: { usage: {
      input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 30,
      output_tokens_details: { reasoning_tokens: 20 },
    } } });
    expect(tracker.usage()).toEqual({ inputTokens: 100, cachedReadTokens: 60, outputTokens: 10, thinkingTokens: 20 });
  });
});
