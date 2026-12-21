import { sanitizeErrorMessage } from '../../sync/contracts.mjs';

const API_ROOT = 'https://api.themoviedb.org/3';
const DEFAULT_TIMEOUT_MS = 8000;

export class TmdbConfigError extends Error {
  constructor(message) { super(message); this.name = 'TmdbConfigError'; this.retryable = false; }
}

export class TmdbHttpError extends Error {
  constructor(status) {
    super(`TMDB request failed with HTTP ${status}.`);
    this.name = 'TmdbHttpError';
    this.status = status;
    this.retryable = status === 408 || status === 429 || status >= 500;
  }
}

/** Server-only TMDB client. It never logs credentials or runs unless explicitly enabled. */
export function createTmdbClient(options = {}) {
  const token = options.token ?? process.env.TMDB_READ_ACCESS_TOKEN;
  const enabled = options.enabled ?? process.env.TMDB_METADATA_SYNC_ENABLED === 'true';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function getMovie(movieId, { signal } = {}) {
    if (!enabled) throw new TmdbConfigError('TMDB metadata sync is disabled.');
    if (!token || !token.trim()) throw new TmdbConfigError('TMDB_READ_ACCESS_TOKEN is not configured.');
    if (!Number.isSafeInteger(Number(movieId)) || Number(movieId) <= 0) {
      throw new TmdbConfigError('A valid TMDB movie id is required.');
    }
    if (typeof fetchImpl !== 'function') throw new TmdbConfigError('Fetch is unavailable in this runtime.');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromCaller = () => controller.abort(signal.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener('abort', abortFromCaller, { once: true });

    try {
      const response = await fetchImpl(`${API_ROOT}/movie/${Number(movieId)}?language=en-US`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new TmdbHttpError(response.status);
      return await response.json();
    } catch (error) {
      if (error instanceof TmdbHttpError || error instanceof TmdbConfigError) throw error;
      if (controller.signal.aborted) {
        const timeout = new Error('TMDB request timed out or was aborted.');
        timeout.name = 'AbortError';
        timeout.retryable = false;
        throw timeout;
      }
      const safe = new Error(sanitizeErrorMessage(error?.message ?? 'TMDB request failed.'));
      safe.retryable = true;
      throw safe;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  }

  return Object.freeze({ getMovie });
}
