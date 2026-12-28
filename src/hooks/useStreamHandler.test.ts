import { describe, expect, it, vi } from 'vitest';
import { readRouterStream, type StreamHandlerCallbacks } from './useStreamHandler';

function createMockStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
      } else {
        controller.close();
      }
    },
  });
}

function createErrorStream(beforeError: string[], error: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < beforeError.length) {
        controller.enqueue(encoder.encode(beforeError[index++]));
      } else {
        controller.error(error);
      }
    },
  });
}

function makeCallbacks(): StreamHandlerCallbacks {
  return {
    onFirstToken: vi.fn(),
    onUsageUpdate: vi.fn(),
    onContentUpdate: vi.fn(),
  };
}

describe('useStreamHandler — readRouterStream', () => {
  it('does not report a malformed empty stream as a successful answer', async () => {
    const result = await readRouterStream(createMockStream(['data: {bad\n\ndata: [DONE]\n\n']), 10, makeCallbacks());
    expect(result.isDoneReceived).toBe(true);
    expect(result.terminationStatus).toBe('interrupted');
    expect(result.assistantContent).toBe('');
  });

  it('stops at DONE even when trailing data arrives on an open socket', async () => {
    const cancel = vi.fn();
    const frame = (text: string) => 'data: ' + JSON.stringify({ type: 'content_block_delta', delta: { text } }) + '\n\n';
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame('Keep') + 'data: [DONE]\n\n' + frame('Ignore')));
      },
      cancel,
    });
    const result = await readRouterStream(stream, 10, makeCallbacks());
    expect(result.terminationStatus).toBe('completed');
    expect(result.assistantContent).toBe('Keep');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('handles a complete stream with deltas, meta, receipt, and [DONE]', async () => {
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Hello "}}\n\n',
      'data: {"type":"content_block_delta","delta":{"text":"world!"}}\n\n',
      'data: {"type":"meta","cost":{"finalUsd":0.00042}}\n\n',
      'data: {"type":"receipt","executionId":"ex-123","status":"completed","settlement":{"state":"settled","committedUsd":0.00042,"pendingCalls":0},"calls":[{"costStatus":"settled","totalCost":0.00042}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Hello world!');
    expect(result.streamedFinalUsd).toBe(0.00042);
    expect(result.receipt?.executionId).toBe('ex-123');
    expect(result.receipt?.settlement.state).toBe('settled');
    expect(result.isDoneReceived).toBe(true);
    expect(result.terminationStatus).toBe('completed');
    expect(callbacks.onFirstToken).toHaveBeenCalledTimes(1);
    expect(callbacks.onContentUpdate).toHaveBeenCalled();
  });

  it('detects early EOF as interrupted when stream closes without [DONE] or receipt', async () => {
    // Upstream abruptly closed the socket after partial tokens
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Partial thoughts..."}}\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Partial thoughts...');
    expect(result.isDoneReceived).toBe(false);
    expect(result.receipt).toBeUndefined();
    expect(result.streamedFinalUsd).toBeUndefined();
    expect(result.terminationStatus).toBe('interrupted');
  });

  it.each([
    ['missing settlement', { type: 'receipt', executionId: 'bad-missing', status: 'completed', calls: [] }],
    ['null settled amount', { type: 'receipt', executionId: 'bad-null', status: 'completed', settlement: { state: 'settled', committedUsd: null, pendingCalls: 0 }, calls: [{ costStatus: 'settled', totalCost: 0 }] }],
    ['negative settled amount', { type: 'receipt', executionId: 'bad-negative', status: 'completed', settlement: { state: 'settled', committedUsd: -1, pendingCalls: 0 }, calls: [{ costStatus: 'settled', totalCost: 0 }] }],
    ['non-numeric settled amount', { type: 'receipt', executionId: 'bad-nan', status: 'completed', settlement: { state: 'settled', committedUsd: 'NaN', pendingCalls: 0 }, calls: [{ costStatus: 'settled', totalCost: 0 }] }],
    ['settled with pending calls', { type: 'receipt', executionId: 'bad-pending', status: 'completed', settlement: { state: 'settled', committedUsd: 0, pendingCalls: 1 }, calls: [{ costStatus: 'settled', totalCost: 0 }] }],
    ['settled without calls', { type: 'receipt', executionId: 'bad-empty', status: 'completed', settlement: { state: 'settled', committedUsd: 0, pendingCalls: 0 }, calls: [] }],
    ['released with a charge', { type: 'receipt', executionId: 'bad-released', status: 'failed', settlement: { state: 'released', committedUsd: 1, pendingCalls: 0 }, calls: [] }],
    ['released with calls', { type: 'receipt', executionId: 'bad-released-call', status: 'failed', settlement: { state: 'released', committedUsd: 0, pendingCalls: 0 }, calls: [{ costStatus: 'settled', totalCost: 1 }] }],
    ['settled with an unresolved call', { type: 'receipt', executionId: 'bad-settled-call', status: 'completed', settlement: { state: 'settled', committedUsd: 1, pendingCalls: 0 }, calls: [{ costStatus: 'pending', totalCost: 1 }] }],
  ])('ignores malformed receipt settlement (%s) without dropping streamed content', async (_case, event) => {
    const result = await readRouterStream(createMockStream([
      'data: {"type":"content_block_delta","delta":{"text":"Keep the answer"}}\n\n',
      `data: ${JSON.stringify(event)}\n\n`,
      'data: [DONE]\n\n',
    ]), 0, makeCallbacks());

    expect(result.assistantContent).toBe('Keep the answer');
    expect(result.receipt).toBeUndefined();
    expect(result.isDoneReceived).toBe(true);
  });

  it('does not confirm a malformed transcript marker, while preserving valid settlement and content', async () => {
    const result = await readRouterStream(createMockStream([
      'data: {"type":"content_block_delta","delta":{"text":"Keep the answer"}}\n\n',
      `data: ${JSON.stringify({ type: 'receipt', executionId: 'transcript-bad', status: 'completed', settlement: { state: 'settled', committedUsd: 0, pendingCalls: 0 }, calls: [{ costStatus: 'settled', totalCost: 0 }], transcript: { saved: 'true' } })}\n\n`,
      'data: [DONE]\n\n',
    ]), 0, makeCallbacks());

    expect(result.assistantContent).toBe('Keep the answer');
    expect(result.receipt?.settlement).toEqual({ state: 'settled', committedUsd: 0, pendingCalls: 0 });
    expect(result.receipt).not.toHaveProperty('transcript');
  });

  it.each(['close', 'error'] as const)('emits a complete trailing event when the stream ends with %s before a blank line', async (ending) => {
    const finalEvent = 'data: {"type":"content_block_delta","delta":{"text":"Trailing useful text"}}';
    const stream = ending === 'close' ? createMockStream([finalEvent]) : createErrorStream([finalEvent], new Error('network dropped'));
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Trailing useful text');
    expect(callbacks.onContentUpdate).toHaveBeenLastCalledWith('Trailing useful text', []);
    expect(result.terminationStatus).toBe(ending === 'close' ? 'interrupted' : 'error');
  });

  it('keeps an unterminated valid event when the user stops', async () => {
    const abort = new AbortController();
    const callbacks = makeCallbacks();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"text":"Stopped tail"}}'));
      },
    });
    const resultPromise = readRouterStream(stream, 10, callbacks, abort.signal);
    await vi.waitFor(() => expect(callbacks.onContentUpdate).toHaveBeenCalled());
    abort.abort();
    const result = await resultPromise;
    expect(result.terminationStatus).toBe('cancelled');
    expect(result.assistantContent).toBe('Stopped tail');
    expect(callbacks.onContentUpdate).toHaveBeenLastCalledWith('Stopped tail', []);
  });

  it('ignores malformed trailing JSON without fabricating content', async () => {
    const callbacks = makeCallbacks();
    const result = await readRouterStream(createMockStream(['data: {"type":"content_block_delta"']), 10, callbacks);
    expect(result.terminationStatus).toBe('interrupted');
    expect(result.assistantContent).toBe('');
  });

  it('handles client cancellation via AbortSignal', async () => {
    const abortController = new AbortController();
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Will be stopped"}}\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    // Abort before or during stream read
    abortController.abort();
    const result = await readRouterStream(stream, 10, callbacks, abortController.signal);

    expect(result.terminationStatus).toBe('cancelled');
  });

  it('tolerates malformed frames without dropping subsequent deltas', async () => {
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Valid 1 "}}\n\n',
      'data: {corrupted json frame\n\n',
      ': keepalive comment\n\n',
      'data: {"type":"content_block_delta","delta":{"text":"Valid 2"}}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Valid 1 Valid 2');
    expect(result.isDoneReceived).toBe(true);
    expect(result.terminationStatus).toBe('completed');
  });

  it('captures transport read errors cleanly and preserves partial content', async () => {
    const stream = createErrorStream(
      ['data: {"type":"content_block_delta","delta":{"text":"Before drop."}}\n\n'],
      new Error('Transport connection reset'),
    );
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Before drop.');
    expect(result.terminationStatus).toBe('error');
    expect(result.error).toBeDefined();
    expect((result.error as Error).message).toBe('Transport connection reset');
  });

  it('handles pending settlement receipts gracefully', async () => {
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Async task started"}}\n\n',
      'data: {"type":"receipt","executionId":"ex-async","status":"started","settlement":{"state":"pending","committedUsd":0,"pendingCalls":1},"calls":[]}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Async task started');
    expect(result.receipt?.settlement.state).toBe('pending');
    expect(result.terminationStatus).toBe('completed');
  });

  it('marks early stream close as interrupted even when a receipt was emitted before [DONE]', async () => {
    const sse = [
      'data: {"type":"content_block_delta","delta":{"text":"Tokens before drop"}}\n\n',
      'data: {"type":"receipt","executionId":"ex-interrupted","status":"started","settlement":{"state":"settled","committedUsd":0.00015,"pendingCalls":0},"calls":[{"costStatus":"settled","totalCost":0.00015}]}\n\n',
      // socket dropped abruptly without [DONE]
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.assistantContent).toBe('Tokens before drop');
    expect(result.isDoneReceived).toBe(false);
    expect(result.receipt).toBeDefined();
    expect(result.receipt?.executionId).toBe('ex-interrupted');
    expect(result.receipt?.settlement.committedUsd).toBe(0.00015);
    // Transport termination is interrupted because [DONE] was never received
    expect(result.terminationStatus).toBe('interrupted');
  });

  it('preserves failed and indeterminate execution receipt outcomes independently of transport completion', async () => {
    const sse = [
      'data: {"type":"receipt","executionId":"ex-fail","status":"failed","terminalOutcome":"upstream_timeout","settlement":{"state":"released","committedUsd":0,"pendingCalls":0},"calls":[]}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = createMockStream(sse);
    const callbacks = makeCallbacks();

    const result = await readRouterStream(stream, 10, callbacks);

    expect(result.isDoneReceived).toBe(true);
    expect(result.terminationStatus).toBe('completed');
    expect(result.receipt?.status).toBe('failed');
    expect(result.receipt?.terminalOutcome).toBe('upstream_timeout');
    expect(result.receipt?.settlement.state).toBe('released');
  });
});
