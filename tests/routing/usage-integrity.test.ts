import { describe, expect, it } from 'vitest';
import { checkOpenCodeGoAllowance } from '../../supabase/functions/_shared/opencode_allowance';
import {
  createUsageTracker, consumeStreamUsage, extractGoogleStructuredUsage,
} from '../../supabase/functions/router/usage';

describe('usage evidence at the provider boundary', () => {
  const complete = { prompt_tokens: 40, completion_tokens: 20 };
  it.each([
    { status: ['ok'], percent: 0 }, { status: 1, percent: 0 }, { status: 'ok', percent: '12' },
    { status: 'ok', percent: 100 }, { status: 'ok', percent: -1 },
    { status: 'rate-limited', percent: 15 }, { percent: 0 }, null,
  ])('keeps a malformed or exhausted allowance closed %j', async (weekly) => {
    const rolling = { status: 'ok', percent: 10 };
    const fetcher = async () => Response.json({ usage: { rolling, weekly, monthly: rolling } });
    expect(await checkOpenCodeGoAllowance('fixture', fetcher)).not.toBe('verified');
  });

  it('admits three well-formed allowance windows with capacity', async () => {
    const meter = { status: 'ok', percent: 99.9 };
    const fetcher = async () => Response.json({ usage: { rolling: meter, weekly: meter, monthly: meter } });
    expect(await checkOpenCodeGoAllowance('fixture', fetcher)).toBe('verified');
  });

  it.each(['other-variant', 'bad model', ['right'], { id: 'right' }])(
    'does not erase contradictory model evidence with a later clean usage frame %j', (model) => {
      const tracker = createUsageTracker('openrouter', 'chat_completions');
      tracker.observe({ model: 'right' });
      tracker.observe({ model });
      tracker.observe({ model: 'right', usage: complete });
      expect(tracker.usage()).toBeNull();
    },
  );

  it.each([
    { prompt_tokens: 40 },
    { completion_tokens: 9 },
    { ...complete, prompt_tokens: '40' },
    { ...complete, completion_tokens: 0.125 },
    { ...complete, prompt_tokens: -5 },
    { ...complete, total_tokens: 59 },
    { ...complete, prompt_tokens: Number.MAX_SAFE_INTEGER + 1 },
    { ...complete, completion_tokens_details: { reasoning_tokens: 21 } },
    { ...complete, completion_tokens_details: { reasoning_tokens: -1 } },
    { ...complete, completion_tokens_details: 'incorrect' },
    { ...complete, prompt_tokens_details: { cached_tokens: 41 } },
    { ...complete, prompt_tokens_details: { cached_tokens: 0.5 } },
  ])('does not settle incomplete, contradictory or invalid chat counts %j', usage => {
    const tracker = createUsageTracker('openrouter');
    tracker.observe({ usage });
    expect(tracker.usage()).toBeNull();
  });

  it('never combines independent partial frames or recycles old details', () => {
    const tracker = createUsageTracker('openai');
    tracker.observe({ usage: { prompt_tokens: 40 } });
    tracker.observe({ usage: { completion_tokens: 20 } });
    expect(tracker.usage()).toBeNull();
    tracker.observe({ usage: { ...complete, prompt_tokens_details: { cached_tokens: 20 } } });
    expect(tracker.usage()?.cachedReadTokens).toBe(20);
    tracker.observe({ usage: { ...complete, completion_tokens: 0 } });
    expect(tracker.usage()).toEqual({ inputTokens: 40, outputTokens: 0, thinkingTokens: 0 });
    tracker.observe({ usage: { ...complete, completion_tokens: '5' } });
    expect(tracker.usage()).toBeNull();
  });

  it('Responses separates reasoning and rejects contradictory or incomplete reports', () => {
    const tracker = createUsageTracker('openai', 'responses');
    const usage = { input_tokens: 40, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 } };
    tracker.observe({ type: 'response.incomplete', response: { usage } });
    expect(tracker.usage()).toEqual({ inputTokens: 40, outputTokens: 15, thinkingTokens: 5 });
    for (const bad of [{ output_tokens: 20 }, { ...usage, output_tokens: 4 }, { ...usage, output_tokens: null }]) {
      tracker.observe({ type: 'response.completed', response: { usage: bad } });
      expect(tracker.usage()).toBeNull();
    }
  });

  it('a Messages start is provisional, and cache buckets are counted once', () => {
    const tracker = createUsageTracker('anthropic');
    tracker.observe({ type: 'message_start', message: { usage: {
      input_tokens: 20, output_tokens: 0, cache_read_input_tokens: 3, cache_creation_input_tokens: 7,
    } } });
    expect(tracker.usage()).toBeNull();
    tracker.observe({ type: 'message_delta', usage: { output_tokens: 10 } });
    expect(tracker.usage()).toEqual({
      inputTokens: 30, outputTokens: 10, thinkingTokens: 0, cachedReadTokens: 3, cachedWriteTokens: 7,
    });
    tracker.observe({ type: 'message_delta', usage: { output_tokens: 1.5 } });
    expect(tracker.usage()).toBeNull();
  });

  it('requires complete structured and streaming Gemini counts', () => {
    const usage = { promptTokenCount: 20, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 28 };
    const read = (usageMetadata: unknown) => extractGoogleStructuredUsage(JSON.stringify({ usageMetadata }));
    expect(read(usage)).toEqual({ inputTokens: 20, outputTokens: 5, thinkingTokens: 3 });
    for (const invalid of [{ candidatesTokenCount: 3 }, { ...usage, totalTokenCount: 25 },
      { ...usage, thoughtsTokenCount: -1 }, { ...usage, cachedContentTokenCount: 21 }]) {
      expect(read(invalid)).toBeNull();
    }
    const tracker = createUsageTracker('google');
    tracker.observe({ usageMetadata: usage });
    tracker.observe({ usageMetadata: { promptTokenCount: 9 } });
    expect(tracker.usage()).toBeNull();
  });

  it('a broken transport cannot promote a provisional count', async () => {
    const tracker = createUsageTracker('google');
    const encoder = new TextEncoder();
    let first = true;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!first) return controller.error(new Error('Disconnected'));
        first = false;
        controller.enqueue(encoder.encode('data: {"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":1}}\n\n'));
      },
    });
    expect(await consumeStreamUsage(stream, tracker)).toBeNull();
  });
});
