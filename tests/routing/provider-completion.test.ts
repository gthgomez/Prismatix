import { describe, expect, it, vi } from 'vitest';
import { dispatchServingRoute, readDebateStage } from '../../supabase/functions/router/provider_stream.ts';
import { createNormalizedProxyStream } from '../../supabase/functions/router/sse_normalizer.ts';
import { consumeStreamUsage, createUsageTracker } from '../../supabase/functions/router/usage.ts';
import { servingRouteFixture } from '../helpers/serving-route-fixtures.ts';

type Provider = 'openrouter' | 'anthropic' | 'openai' | 'google';
const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\r\n\r\n';
const done = 'data: [DONE]\n\n';
const chat = frame({ choices: [{ delta: { content: 'Text' } }] });
const stop = frame({ choices: [{ finish_reason: 'stop' }] });
const length = frame({ choices: [{ finish_reason: 'length' }] });
const messages = frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Text' } });
const messageStop = frame({ type: 'message_stop' });
const responses = frame({ type: 'response.output_text.delta', delta: 'Text' });
const completed = frame({ type: 'response.completed', response: { status: 'completed' } });
const google = frame({ candidates: [{ content: { parts: [{ text: 'Text' }] } }] });
const googleStop = frame({ candidates: [{ finishReason: 'STOP' }] });

async function dispatch(provider: Provider, stream: string) {
  const route = servingRouteFixture(provider, 'fixture-model');
  const signal = new AbortController().signal;
  const upstream = await dispatchServingRoute({
    route, signal, outputCap: 200, apiKey: 'fixture', getEnv: () => undefined,
    messages: [{ role: 'user', content: 'Hello' }], images: [],
    fetchFn: async () => new Response(stream),
  });
  return { route, signal, upstream };
}

async function read(provider: Provider, stream: string) {
  const { route, upstream } = await dispatch(provider, stream);
  // The router meters the other branch independently, including failed answers.
  const [upstreamBody, usageBody] = upstream.response.body!.tee();
  const usage = consumeStreamUsage(usageBody, createUsageTracker(provider, route.protocol));
  const onComplete = vi.fn();
  const onError = vi.fn();
  const proxy = createNormalizedProxyStream({
    upstreamBody, extractDeltas: upstream.extractDeltas, isComplete: upstream.isComplete,
    onDelta: () => {}, onComplete, onError,
  });
  return { text: new Response(proxy).text(), usage, onComplete, onError };
}

describe('provider answer completion', () => {
  it.each([
    ['openrouter', chat + stop],
    ['openrouter', chat + frame({ choices: [{ delta: { tool_calls: [], refusal: null }, native_finish_reason: 'end_turn', finish_reason: 'stop' }] }) + done],
    ['openrouter', chat + 'data: [DONE]'],
    ['openrouter', chat + stop + frame({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } }) + done],
    ['openrouter', frame({ choices: [{ delta: { content: [{ type: 'text', text: 'Text' }] } }] }) + done],
    ['anthropic', ': ping\n\n' + messages + frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }) + messageStop],
    ['anthropic', frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Hidden' } }) + messages + messageStop],
    ['openai', responses + completed],
    ['openai', frame({ type: 'response.output_text.delta', delta: { text: 'Text' } }) + completed],
    ['google', google + googleStop],
    ['google', google + frame({ promptFeedback: { blockReason: 'BLOCK_REASON_UNSPECIFIED', safetyRatings: [{ blocked: false }] }, candidates: [{ finishReason: 'STOP', safetyRatings: [{ blocked: false }] }] })],
    ['google', google + frame({ candidates: [{ content: { role: 'model' }, finishReason: 'STOP' }] })],
    ['google', frame({ candidates: [{ content: { parts: [{ text: 'Text' }] }, finishReason: 'STOP' }] })],
    ['google', frame({ candidates: [{ content: { parts: [{ text: 'Hidden', thought: true }] } }] }) + google + googleStop],
  ] as const)('keeps the legacy wire shape for complete %s output', async (provider, stream) => {
    const result = await read(provider, stream);
    expect(await result.text).toBe('data: {"type":"content_block_delta","delta":{"text":"Text"}}\n\n' + done);
    expect(result.onComplete).toHaveBeenCalledOnce();
    expect(result.onError).not.toHaveBeenCalled();
  });

  it.each([
    ['openrouter', 'bare EOF', chat],
    ['openrouter', 'empty answer', done],
    ['openrouter', 'blank answer', frame({ choices: [{ delta: { content: '  ' } }] }) + done],
    ['openrouter', 'length limit', chat + length + done],
    ['openrouter', 'content filter', chat + frame({ choices: [{ finish_reason: 'content_filter' }] }) + done],
    ['openrouter', 'refusal', chat + frame({ choices: [{ delta: { refusal: 'no' } }] }) + done],
    ['openrouter', 'multiple candidates', chat + frame({ choices: [{}, {}] }) + done],
    ['openrouter', 'bad JSON', chat + 'data: {bad\n\n' + done],
    ['openrouter', 'invalid text', chat + frame({ choices: [{ delta: { content: 42 } }] }) + done],
    ['openrouter', 'invalid text part', chat + frame({ choices: [{ delta: { content: [{ text: 42 }] } }] }) + done],
    ['openrouter', 'invalid delta', chat + frame({ choices: [{ delta: 'missing content' }] }) + done],
    ['openrouter', 'provider length signal', chat + frame({ choices: [{ native_finish_reason: 'length' }] }) + done],
    ['openrouter', 'conflicting tool call', chat + frame({ choices: [{ delta: { tool_calls: [{ type: 'function' }] }, finish_reason: 'stop' }] }) + done],
    ['openrouter', 'nonstream refusal in stop frame', chat + frame({ choices: [{ message: { refusal: 'Declined' }, finish_reason: 'stop' }] }) + done],
    ['openrouter', 'legacy function delta', chat + frame({ choices: [{ delta: { function_call: { name: 'example' } } }] }) + stop],
    ['openrouter', 'reasoning mislabeled as content', frame({ choices: [{ delta: { content: [{ type: 'reasoning', text: 'Hidden' }] } }] }) + stop],
    ['openrouter', 'choice error with stop', chat + frame({ choices: [{ error: { message: 'private' }, finish_reason: 'stop' }] }) + done],
    ['openrouter', 'SSE failure', chat + 'event: error\ndata: {"message":"private"}\n\n' + done],
    ['openrouter', 'late error', chat + done + frame({ error: { message: 'private' } })],
    ['openrouter', 'late text', chat + stop + chat + done],
    ['anthropic', 'wrong terminator', messages + done],
    ['anthropic', 'refusal', messages + frame({ type: 'message_delta', delta: { stop_reason: 'refusal' } }) + messageStop],
    ['anthropic', 'token limit', messages + frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }) + messageStop],
    ['anthropic', 'invalid delta', messages + frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 7 } }) + messageStop],
    ['openai', 'wrong terminal status', responses + frame({ type: 'response.completed', response: { status: 'incomplete' } })],
    ['openai', 'invalid delta', responses + frame({ type: 'response.output_text.delta', delta: { text: 7 } }) + completed],
    ['openai', 'incomplete output item', responses + frame({ type: 'response.completed', response: { output: [{ status: 'incomplete' }] } })],
    ['openai', 'nested refusal', responses + frame({ type: 'response.completed', response: { output: [{ content: [{ type: 'refusal' }] }] } })],
    ['openai', 'refusal delta', responses + frame({ type: 'response.refusal.delta', delta: 'no' }) + completed],
    ['openai', 'refusal part', responses + frame({ type: 'response.content_part.done', part: { type: 'refusal' } }) + completed],
    ['openai', 'error object', responses + frame({ type: 'response.completed', response: { error: { message: 'private' } } })],
    ['google', 'no stop', google + done],
    ['google', 'safety block', google + frame({ candidates: [{ finishReason: 'SAFETY' }] })],
    ['google', 'blocked prompt with stop', google + frame({ promptFeedback: { safetyRatings: [{ blocked: true }] }, candidates: [{ finishReason: 'STOP' }] })],
    ['google', 'blocked candidate with stop', google + frame({ candidates: [{ finishReason: 'STOP', safetyRatings: [{ blocked: true }] }] })],
    ['google', 'malformed thought marker', google + frame({ candidates: [{ content: { parts: [{ text: 'Hidden', thought: 'true' }] } }] }) + googleStop],
    ['google', 'undispatched function', google + frame({ candidates: [{ content: { parts: [{ functionCall: { name: 'example' } }] } }] }) + googleStop],
    ['google', 'invalid text part', google + frame({ candidates: [{ content: { parts: [{ text: 7 }] } }] }) + googleStop],
    ['google', 'invalid parts array', google + frame({ candidates: [{ content: { parts: 'bad' } }] }) + googleStop],
    ['google', 'token limit', google + frame({ candidates: [{ finishReason: 'MAX_TOKENS' }] })],
  ] as const)('%s rejects %s for both ordinary and debate answers', async (provider, _scenario, stream) => {
    const result = await read(provider, stream);
    await expect(result.text).rejects.toThrow(/^provider_stream_\w+$/);
    expect(result.onComplete).not.toHaveBeenCalled();
    expect(result.onError).toHaveBeenCalledOnce();
    const { upstream, route, signal } = await dispatch(provider, stream);
    expect(await readDebateStage(upstream, route.protocol, signal, 500)).toBe('');
  });

  it('keeps valid usage after length exhaustion without accepting an unfinished answer', async () => {
    const usage = frame({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } });
    const result = await read('openrouter', chat + length + usage + done);
    await expect(result.text).rejects.toThrow('provider_stream_incomplete');
    expect(await result.usage).toEqual({ inputTokens: 12, outputTokens: 2, thinkingTokens: 0 });
    expect(result.onComplete).not.toHaveBeenCalled();
    expect(result.onError).toHaveBeenCalledOnce();
  });
});
