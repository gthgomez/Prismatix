// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createExecutionOutputBudget } from '../../supabase/functions/router/admission.ts';
import { priceSnapshotForRoute } from '../../supabase/functions/router/metered_call.ts';
import { servingRouteFixture } from '../helpers/serving-route-fixtures.ts';
import { dispatchMemoryToolStream, memoryToolInputCeiling } from '../../supabase/functions/router/memory_tools.ts';
import { createNormalizedProxyStream } from '../../supabase/functions/router/sse_normalizer.ts';

const usage = { prompt_tokens: 40, completion_tokens: 20 };
const text = { content: 'Sample answer.' };
const call = {
  index: 0,
  id: 'example',
  type: 'function',
  function: { name: 'search_memory', arguments: '{"query":"preferences"}' },
};
const tool = { tool_calls: [call] };
const done = 'data: [DONE]\n\n';
const frame = (delta: unknown, finish_reason?: string) =>
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }], usage }) + '\n\n';
const completed = frame(text, 'stop') + done;

function fixtures(first: string | Response | ReadableStream<Uint8Array>) {
  const request = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(first instanceof Response ? first : new Response(first))
    .mockImplementation(async () => new Response(completed));
  const rpc = vi.fn(async (name: string, _params?: Record<string, unknown>) => ({
    data: name === 'memory_search' ? [] : { id: 'row' }, error: null,
  }));
  const abort = new AbortController();
  const usagePromises: Promise<unknown>[] = [];
  const params = {
    gateway: 'openrouter' as const,
    model: 'example-model',
    endpoint: 'https://provider.invalid/chat/completions',
    resolveKey: async () => 'fixture',
    messages: [{ role: 'user', content: 'Recall my preferences' }],
    maxTokens: 256,
    signal: abort.signal,
    meter: {
      store: { rpc }, execution: { id: 'exec' } as never,
      stage: 'baseline', participant: 'openrouter', attemptNumber: 1,
      requestedModel: 'example-model',
      priceSnapshot: { inputRatePer1M: 2, outputRatePer1M: 10, requestUsd: 0 },
      outputBudget: createExecutionOutputBudget(0.5), usagePromises,
    },
    client: { rpc }, subject: 'fixture-owner',
  };
  const rows = (name: string) => rpc.mock.calls.filter(([key]) => key === name).map(([, value]) => value);
  return { params, request, abort, rpc, rows };
}

async function read(f: ReturnType<typeof fixtures>) {
  const result = await dispatchMemoryToolStream(f.params);
  const complete = vi.fn();
  const failed = vi.fn();
  const wire = new Response(createNormalizedProxyStream({
    upstreamBody: result.response.body!, extractDeltas: result.extractDeltas,
    onDelta: () => {}, onComplete: complete, onError: failed,
  })).text();
  return { result, wire, complete, failed };
}

afterEach(() => vi.restoreAllMocks());

describe('memory tool round boundaries', () => {
  it.each([
    ['answer EOF', frame(text)],
    ['tool EOF', frame(tool)],
    ['truncated arguments', frame({ tool_calls: [{ ...call, function: { ...call.function, arguments: '{"query":' } }] }) + done],
    ['unknown tool', frame({ tool_calls: [{ ...call, function: { ...call.function, name: 'unknown' } }] }) + done],
    ['duplicate IDs', frame({ tool_calls: [call, { ...call, index: 1 }] }) + done],
    ['foreign argument', frame({ tool_calls: [{ ...call, function: { ...call.function, arguments: '{"query":"x","user_id":"y"}' } }] }) + done],
    ['bad second call', frame({ tool_calls: [call, { ...call, index: 1, id: 'bad', function: { name: 'read_memory', arguments: '{}' } }] }) + done],
    ['tool but stop', frame(tool, 'stop') + done],
    ['missing tool', frame(text, 'tool_calls') + done],
    ['answer length limit', frame(text, 'length') + done],
    ['tool length limit', frame(tool, 'length') + done],
    ['content filter', frame(text, 'content_filter') + done],
    ['refusal', frame(text) + frame({ refusal: 'refused' }) + done],
    ['invalid frame', frame(tool) + 'data: {malformed\n\n' + done],
    ['non-choice frame', frame(tool) + 'data: {"unexpected":"payload"}\n\n' + done],
    ['late error', frame(tool) + done + 'event: error\ndata: {"message":"private"}\n\n'],
  ])('rejects %s before memory lookup or another inference and preserves valid usage', async (_label, stream) => {
    const f = fixtures(stream);
    const { wire, complete, failed } = await read(f);
    await expect(wire).rejects.toThrow();
    expect(complete).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.rows('memory_search')).toHaveLength(0);
    expect(f.rows('memory_read')).toHaveLength(0);
    expect(f.rows('px03_record_model_call').slice(-1)[0]).toMatchObject({ p_cost_status: 'settled', p_total_cost: .00028 });
  });

  it.each([frame(tool, 'tool_calls'), frame(tool) + done])('accepts a complete memory request and its final answer', async stream => {
    const f = fixtures(stream);
    const { wire, complete, failed, result } = await read(f);
    expect(await wire).toContain('Sample answer.');
    expect(complete).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.rows('memory_search')).toHaveLength(1);
    expect(f.params.meter.usagePromises).toEqual([result.usagePromise]);
    expect(await result.usagePromise).toMatchObject({ inputTokens: 80, outputTokens: 40 });
  });

  it('never starts a request for a previously aborted turn', async () => {
    const f = fixtures(completed);
    f.abort.abort();
    await expect(dispatchMemoryToolStream(f.params)).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.request).not.toHaveBeenCalled();
  });

  it('cancellation after a complete tool frame prevents a follow-up and preserves measured usage', async () => {
    const f = fixtures(frame(tool) + done);
    f.rpc.mockImplementation(async name => {
      if (name === 'memory_search') f.abort.abort();
      return { data: name === 'memory_search' ? [] : { id: 'row' }, error: null };
    });
    const result = await read(f);
    await expect(result.wire).rejects.toThrow();
    expect(f.rows('memory_search')).toHaveLength(1);
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.rows('px03_record_model_call').slice(-1)[0]).toMatchObject({ p_cost_status: 'settled' });
  });

  it('counts all three potential request fees and blocks a tool loop whose input reservation cannot fit', async () => {
    const f = fixtures(frame(tool) + done);
    const input = memoryToolInputCeiling(f.params.messages, 2);
    expect(memoryToolInputCeiling(f.params.messages, 2, 0.01)).toBeCloseTo(input + 0.03, 9);
    await expect(dispatchMemoryToolStream({ ...f.params, maxInputUsd: 0.5 })).rejects.toThrow('memory_tool_budget_exhausted');
    expect(f.request).not.toHaveBeenCalled();
  });

  it('does not exceed the quoted input allowance when a provider appends excessive tool context', async () => {
    const f = fixtures(frame({ ...tool, content: 'x'.repeat(60000) }, 'tool_calls') + done);
    const result = await dispatchMemoryToolStream({
      ...f.params, maxInputUsd: memoryToolInputCeiling(f.params.messages, 2),
    });
    const wire = await result.response.text();
    expect(wire).not.toContain('[DONE]');
    expect(f.request).toHaveBeenCalledOnce();
  });

  it('cannot make a paid retry when a memory lookup fails', async () => {
    const f = fixtures(frame(tool, 'tool_calls') + done);
    f.rpc.mockImplementation(async name => {
      if (name === 'memory_search') throw new Error('private storage detail');
      return { data: { id: 'row' }, error: null };
    });
    const result = await dispatchMemoryToolStream(f.params);
    const wire = await result.response.text();
    expect(wire).not.toContain('private storage detail');
    expect(wire).not.toContain('[DONE]');
    expect(f.request).toHaveBeenCalledOnce();
  });

  it('cancels a stalled provider reader and keeps the uncertain call pending', async () => {
    const cancel = vi.fn();
    const f = fixtures(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(frame(tool))); },
      cancel,
    }));
    const result = await dispatchMemoryToolStream(f.params);
    await result.response.body!.cancel('stopped');
    expect(await result.usagePromise).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.rows('memory_search')).toHaveLength(0);
    expect(f.rows('px03_record_model_call').slice(-1)[0]).toMatchObject({ p_cost_status: 'pending' });
    expect(f.rows('px03_enqueue_reconciliation')).toHaveLength(1);
  });
});

describe('routed memory provider status and follow-ups', () => {
  const route = { ...servingRouteFixture('openrouter', 'example-model'), canonicalId: 'canonical' };
  function routed(first: string | Response) {
    const f = fixtures(first);
    const params = {
      ...f.params, route, meter: { ...f.params.meter, priceSnapshot: priceSnapshotForRoute(route) },
    };
    return { ...f, params };
  }

  it.each([401, 402, 403, 404, 429, 503])('preserves initial HTTP %s for router recovery without forwarding provider data', async status => {
    const f = routed(new Response('private provider detail', {
      status, headers: { 'x-private': 'private', 'Retry-After': '11' },
    }));
    const result = await dispatchMemoryToolStream(f.params);
    expect(result.response.status).toBe(status);
    expect(result.response.headers.has('x-private')).toBe(false);
    expect(result.response.headers.get('Retry-After')).toBe(status === 429 ? '11' : null);
    expect(await result.response.text()).toBe('');
    expect(await result.usagePromise).toBeNull();
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.rows('px03_record_model_call').slice(-1)[0]).toMatchObject({ p_status: 'failed', p_cost_status: 'pending' });
    expect(f.rows('px03_enqueue_reconciliation')).toHaveLength(1);
  });

  const nextRound = (fields: Record<string, unknown>) =>
    'data: ' + JSON.stringify({ choices: [{ delta: tool, finish_reason: 'tool_calls' }], ...fields }) + '\n\n' + done;

  it.each([
    ['absent usage', {}],
    ['partial usage', { usage: { prompt_tokens: 40 } }],
    ['invalid model', { model: 'not an identifier', usage }],
    ['substituted model', { model: 'different-model', usage }],
  ] as const)('halts on %s before sending memory or making another paid call', async (_label, fields) => {
    const f = routed(nextRound(fields));
    const result = await dispatchMemoryToolStream(f.params);
    const wire = await result.response.text();
    expect(wire).toContain('event: error');
    expect(wire).not.toContain('[DONE]');
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.rows('memory_search')).toHaveLength(0);
    expect(f.rows('px03_record_model_call').slice(-1)[0]).toMatchObject({ p_cost_status: 'pending' });
    expect(f.rows('px03_enqueue_reconciliation')).toHaveLength(1);
  });

  it.each([undefined, 'example-model', 'canonical'])('accepts trusted route usage with optional identity %s', async model => {
    const f = routed(nextRound({ model, usage }));
    const result = await dispatchMemoryToolStream(f.params);
    expect(await result.response.text()).toContain('[DONE]');
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.rows('memory_search')).toHaveLength(1);
    expect(f.rows('px03_enqueue_reconciliation')).toHaveLength(0);
  });
});
