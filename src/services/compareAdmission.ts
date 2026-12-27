// The router starts an optional memory worker after a saved answer. It shares
// the account's execution lease. Poll only status metadata, never memory text.
type MemoryState = { enabled: boolean; jobs: { state: string }[] };

function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

export async function waitForCompareMemory(
  read: (signal: AbortSignal) => Promise<MemoryState>,
  signal: AbortSignal,
  onWait: () => void,
) {
  signal.throwIfAborted();
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    for (const pause of [400, 800, 1500, 2500, 3500, 4500]) {
      const status = await read(bounded);
      if (!status.enabled || !status.jobs.some(job => job.state === 'running' || job.state === 'queued')) break;
      onWait();
      await delay(pause, bounded);
    }
  } catch {
    // An unavailable status endpoint cannot authorize or block a model.
    // The router still performs authoritative admission on every attempt.
  }
  signal.throwIfAborted();
}

export async function runCompareLeg<T>(
  send: () => Promise<T>,
  signal: AbortSignal,
  onRetry: (seconds: number) => void,
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await send();
  } catch (error) {
    // Only this explicit pre-dispatch refusal is safe to resubmit. Never
    // retry a stream, a transport failure, a rate limit or a paid execution.
    const denial = error as { name?: string; status?: number; code?: string; executionId?: string; retryAfterSeconds?: number };
    if (denial?.name !== 'RouterApiError' || denial.status !== 429 || denial.code !== 'active_limit'
      || denial.executionId !== undefined) throw error;
    const seconds = Math.max(1, Math.ceil(denial.retryAfterSeconds ?? 2));
    if (!Number.isFinite(seconds) || seconds > 90) throw error;
    signal.throwIfAborted();
    onRetry(seconds);
    await delay(seconds * 1000, signal);
    signal.throwIfAborted();
    return send();
  }
}
