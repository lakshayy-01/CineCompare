/**
 * AbortSignal-aware sleep helper used by rate limiting and retry backoff.
 */
export function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  const safeMs = Math.max(0, Math.round(ms));
  if (safeMs === 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      reject(err);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, safeMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Computes exponential backoff delay (ms) with bounded cap and optional jitter.
 * Never returns NaN or negative numbers.
 */
export function computeBackoffMs(attemptIndex, options = {}) {
  const baseMs = Number.isFinite(options.baseMs) && options.baseMs > 0 ? options.baseMs : 500;
  const maxMs = Number.isFinite(options.maxMs) && options.maxMs > 0 ? options.maxMs : 60_000;
  const jitterRatio =
    Number.isFinite(options.jitterRatio) && options.jitterRatio >= 0
      ? Math.min(0.5, options.jitterRatio)
      : 0;
  const safeAttempt = Math.max(0, Math.floor(attemptIndex));
  const raw = Math.min(maxMs, baseMs * 2 ** safeAttempt);
  if (jitterRatio === 0) return Math.round(raw);
  const rand = typeof options.randomFn === 'function' ? options.randomFn() : Math.random();
  const offset = (rand * 2 - 1) * jitterRatio * raw;
  return Math.max(0, Math.round(Math.min(maxMs, raw + offset)));
}

/**
 * Simple minimum-interval rate limiter for outbound authorized provider calls.
 * Enforces spacing between sequential requests and honours AbortSignal.
 */
export function createRateLimiter(options = {}) {
  const minIntervalMs =
    Number.isFinite(options.minIntervalMs) && options.minIntervalMs > 0
      ? Math.round(options.minIntervalMs)
      : 0;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  let nextAllowedAt = 0;

  return {
    minIntervalMs,
    async wait(signal) {
      if (signal?.aborted) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      if (minIntervalMs === 0) return;
      const now = nowFn();
      const delayMs = Math.max(0, nextAllowedAt - now);
      nextAllowedAt = Math.max(now, nextAllowedAt) + minIntervalMs;
      if (delayMs > 0) {
        await sleepWithSignal(delayMs, signal);
      }
    },
    reset() {
      nextAllowedAt = 0;
    },
  };
}
