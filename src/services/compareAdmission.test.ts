import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCompareLeg, waitForCompareMemory } from './compareAdmission';

const busy = { name: 'RouterApiError', status: 429, code: 'active_limit', retryAfterSeconds: 90 };

describe('Compare admission', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('waits for the memory lease to clear before dispatching B', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce({ enabled: true, jobs: [{ state: 'queued' }] })
      .mockResolvedValueOnce({ enabled: true, jobs: [{ state: 'running' }] })
      .mockResolvedValue({ enabled: true, jobs: [{ state: 'deferred' }] });
    const send = vi.fn().mockResolvedValue('B');
    const { signal } = new AbortController();
    const done = waitForCompareMemory(read, signal, vi.fn()).then(() => runCompareLeg(send, signal, vi.fn()));
    await vi.advanceTimersByTimeAsync(1199);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await done).toBe('B');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('bounds polling and lets the router decide if status is unavailable', async () => {
    const { signal } = new AbortController();
    const read = vi.fn().mockResolvedValue({ enabled: true, jobs: [{ state: 'running' }] });
    const done = waitForCompareMemory(read, signal, vi.fn());
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
    expect(read).toHaveBeenCalledTimes(6);
    await waitForCompareMemory(vi.fn().mockRejectedValue(new Error('offline')), signal, vi.fn());
  });

  it('honors Retry-After on a confirmed pre-dispatch refusal, once', async () => {
    const send = vi.fn().mockRejectedValue(busy);
    const notify = vi.fn();
    const result = runCompareLeg(send, new AbortController().signal, notify).catch(error => error);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(send).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(90);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe(busy);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the successful leg and retries only a denied leg', async () => {
    const a = vi.fn().mockResolvedValue('A');
    const b = vi.fn().mockRejectedValueOnce(busy).mockResolvedValue('B');
    const { signal } = new AbortController();
    const first = await runCompareLeg(a, signal, vi.fn());
    const next = runCompareLeg(b, signal, vi.fn());
    await vi.advanceTimersByTimeAsync(90_000);
    expect([first, await next]).toEqual(['A', 'B']);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('Stop cancels a scheduled retry', async () => {
    const controller = new AbortController();
    const send = vi.fn().mockRejectedValue(busy);
    const result = runCompareLeg(send, controller.signal, vi.fn()).catch(error => error);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await result).toBe(controller.signal.reason);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...busy, code: 'rate_limited' },
    { ...busy, code: 'budget_exhausted' },
    { ...busy, code: 'duplicate_request', status: 409 },
    { ...busy, executionId: 'possibly-billed' },
    { ...busy, retryAfterSeconds: 91 },
    new Error('disconnected'),
  ])('never retries ambiguous or non-admission failures (%o)', async error => {
    const send = vi.fn().mockRejectedValue(error);
    await expect(runCompareLeg(send, new AbortController().signal, vi.fn())).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
