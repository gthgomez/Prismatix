// sse_normalizer.ts
// Normalizes an upstream provider SSE stream into the Prismatix client wire
// protocol. Shared between the router and tests.
//
// PX06 lifecycle contract (invariant 7 — a disconnect is never success):
//   * `onComplete` runs ONCE and ONLY on upstream completion.
//   * `onCancel`  runs ONCE and ONLY on downstream cancellation.
//   * `onError`   runs ONCE for a mid-stream upstream read error.
// A single-run guard makes every terminal path exclusive. `content_block_delta`
// JSON and the `data: [DONE]` terminator are unchanged for mobile clients; the
// `receipt` event is additive and emitted immediately before `[DONE]`.

import {
  createSseParser,
  encodeSseComment,
  encodeSseEvent,
  isDoneData,
  type SseEvent,
} from '../_shared/sse_parser.ts';
import type { TerminalReceipt } from '../_shared/execution_receipt.ts';

function tryParseJson(input: string): unknown | undefined {
  try {
    return JSON.parse(input);
  } catch {
    return undefined;
  }
}

export interface NormalizedProxyStreamParams {
  upstreamBody: ReadableStream<Uint8Array>;
  extractDeltas: (payload: unknown) => string[];
  /** Provider completion check. Only chat-compatible routes can finish with [DONE] alone. */
  isComplete?: (doneSeen: boolean) => boolean;
  onDelta: (delta: string) => void;
  onComplete: () =>
    | Promise<{ receipt?: TerminalReceipt } | void>
    | { receipt?: TerminalReceipt }
    | void;
  onCancel?: (reason: unknown) => void | Promise<void>;
  onError?: (err: unknown) => void | Promise<void>;
  /** Heartbeat interval while waiting on upstream. Defaults to 15s. */
  heartbeatMs?: number;
  /** Optional metadata event emitted at the start of the stream (e.g. debate participants). */
  initialMeta?: Record<string, unknown>;
}

export function createNormalizedProxyStream(
  params: NormalizedProxyStreamParams,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const parser = createSseParser();
  const heartbeatMs = params.heartbeatMs ?? 15_000;

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let heartbeatId: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  // Single-run guard: at most one of complete / cancel / error terminal path
  // ever runs. This is what forbids a disconnect finalizing as success.
  let terminalRan = false;

  const clearHeartbeat = () => {
    if (heartbeatId !== null) {
      clearInterval(heartbeatId);
      heartbeatId = null;
    }
  };

  const safeEnqueue = (chunk: string): void => {
    if (closed || !controller) return;
    try {
      controller.enqueue(encoder.encode(chunk));
    } catch {
      closed = true;
    }
  };

  const emitDelta = (delta: string) => {
    if (!delta) return;
    params.onDelta(delta);
    // Byte-for-byte identical to the legacy wire shape.
    safeEnqueue(
      encodeSseEvent({
        data: JSON.stringify({ type: 'content_block_delta', delta: { text: delta } }),
      }),
    );
  };

  let doneSeen = false;
  const handleEvent = (event: SseEvent): void => {
    if (event.comment) return;
    if (event.event === 'error') throw new Error('provider_stream_failed');
    if (!event.data.trim()) return;
    if (doneSeen) throw new Error('provider_stream_incomplete');
    if (isDoneData(event)) {
      doneSeen = true;
      return;
    }
    const payload = tryParseJson(event.data);
    if (payload === undefined) throw new Error('provider_stream_malformed');
    const deltas = params.extractDeltas(payload);
    for (const delta of deltas) emitDelta(delta);
  };

  const runComplete = async (): Promise<void> => {
    if (terminalRan) return;
    terminalRan = true;
    clearHeartbeat();
    let result: { receipt?: TerminalReceipt } | void;
    try {
      result = await params.onComplete();
    } catch (err) {
      // The upstream already completed; a completion-side failure must still
      // terminate the client stream rather than hang it.
      console.error('[sse_normalizer] onComplete failed:', err);
      result = undefined;
    }
    const receipt = result && typeof result === 'object' ? result.receipt : undefined;
    if (receipt) {
      safeEnqueue(encodeSseEvent({ data: JSON.stringify({ type: 'receipt', ...receipt }) }));
    }
    safeEnqueue(encodeSseEvent({ data: '[DONE]' }));
    closed = true;
    if (controller) {
      try {
        controller.close();
      } catch {
        // already closed
      }
    }
  };

  const runCancel = async (reason: unknown): Promise<void> => {
    if (terminalRan) return;
    terminalRan = true;
    clearHeartbeat();
    // The client is gone: emit nothing, and NEVER finalize as complete.
    try {
      await params.onCancel?.(reason);
    } catch (err) {
      console.error('[sse_normalizer] onCancel failed:', err);
    }
    try {
      if (reader) await reader.cancel(reason);
    } catch {
      // ignore
    }
  };

  const runError = async (err: unknown): Promise<void> => {
    if (terminalRan) return;
    terminalRan = true;
    clearHeartbeat();
    closed = true;
    // Release only this branch. The router's independent usage reader must
    // still consume late billing frames, including after an output limit.
    void reader?.cancel().catch(() => {});
    if (controller) {
      try {
        controller.error(err);
      } catch {
        // already errored/closed
      }
    }
    // Await the router's terminal handling so a reclaimed isolate cannot drop
    // the settlement/finalize (mirrors runComplete awaiting onComplete).
    try {
      await params.onError?.(err);
    } catch (onErrorErr) {
      console.error('[sse_normalizer] onError failed:', onErrorErr);
    }
  };

  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      reader = params.upstreamBody.getReader();

      if (params.initialMeta) {
        safeEnqueue(
          encodeSseEvent({
            data: JSON.stringify({ type: 'meta', ...params.initialMeta }),
          }),
        );
      }

      if (heartbeatMs > 0 && Number.isFinite(heartbeatMs)) {
        heartbeatId = setInterval(() => {
          safeEnqueue(encodeSseComment('keepalive'));
        }, heartbeatMs);
      }

      (async () => {
        try {
          for (;;) {
            const { done, value } = await reader!.read();
            for (const event of done ? parser.flush() : parser.push(value)) handleEvent(event);
            // For provider streams, check the full response for late failures.
            if (done || (doneSeen && !params.isComplete)) break;
          }
          if (params.isComplete && !params.isComplete(doneSeen)) throw new Error('provider_stream_incomplete');
          await runComplete();
        } catch (err) {
          await runError(err);
        }
      })();
    },
    async cancel(reason) {
      await runCancel(reason);
    },
  });
}
