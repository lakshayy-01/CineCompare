import { createAbortError, isAbortError, type CinemaDataAdapter } from './cinemaAdapter';

export interface MockHarnessConfig {
  /** Artificial delay applied to every adapter call in milliseconds. */
  latencyMs: number;
  /** Random failure probability between 0 (never) and 1 (always). */
  errorRate: number;
  /** Simulates network offline errors for every request. */
  forceOffline: boolean;
  /** Forces the next N calls to fail, then succeeds (useful for testing Retry buttons). */
  failNextCount: number;
  /** Specific adapter method names forced to fail. */
  failMethods: Array<keyof Omit<CinemaDataAdapter, 'sourceMode' | 'disclaimer'>>;
}

export class MockApiError extends Error {
  readonly code: 'OFFLINE' | 'SIMULATED_FAILURE' | 'FORCED_METHOD_FAILURE';
  readonly methodName: string;

  constructor(
    code: 'OFFLINE' | 'SIMULATED_FAILURE' | 'FORCED_METHOD_FAILURE',
    methodName: string,
    message: string
  ) {
    super(message);
    this.name = 'MockApiError';
    this.code = code;
    this.methodName = methodName;
  }
}

export interface MockHarnessAdapter extends CinemaDataAdapter {
  getHarnessConfig(): MockHarnessConfig;
  updateHarnessConfig(patch: Partial<MockHarnessConfig>): MockHarnessConfig;
  resetHarnessConfig(): MockHarnessConfig;
  getCallLog(): Array<{ method: string; timestamp: string; ok: boolean; durationMs: number }>;
  clearCallLog(): void;
}

const DEFAULT_CONFIG: MockHarnessConfig = {
  latencyMs: 0,
  errorRate: 0,
  forceOffline: false,
  failNextCount: 0,
  failMethods: [],
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function clamp(num: number, min: number, max: number): number {
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

/**
 * Wraps any CinemaDataAdapter with configurable artificial latency and error
 * injection so UI loading states, error cards, and retry buttons can be tested
 * deterministically without touching live cinema data.
 */
export function createMockHarnessAdapter(
  baseAdapter: CinemaDataAdapter,
  initialConfig: Partial<MockHarnessConfig> = {}
): MockHarnessAdapter {
  let config: MockHarnessConfig = {
    ...DEFAULT_CONFIG,
    ...initialConfig,
    latencyMs: Math.max(0, Math.round(initialConfig.latencyMs ?? DEFAULT_CONFIG.latencyMs)),
    errorRate: clamp(initialConfig.errorRate ?? DEFAULT_CONFIG.errorRate, 0, 1),
    failNextCount: Math.max(0, Math.round(initialConfig.failNextCount ?? 0)),
    failMethods: [...(initialConfig.failMethods ?? [])],
  };

  const callLog: Array<{ method: string; timestamp: string; ok: boolean; durationMs: number }> = [];

  async function run<T>(
    methodName: keyof Omit<CinemaDataAdapter, 'sourceMode' | 'disclaimer'>,
    fn: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const start = Date.now();
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (config.latencyMs > 0) {
      await sleep(config.latencyMs, signal);
    }
    if (signal?.aborted) {
      throw createAbortError();
    }

    const record = (ok: boolean) => {
      callLog.push({
        method: methodName,
        timestamp: new Date().toISOString(),
        ok,
        durationMs: Date.now() - start,
      });
      if (callLog.length > 50) callLog.shift();
    };

    if (config.forceOffline) {
      record(false);
      throw new MockApiError(
        'OFFLINE',
        methodName,
        `Mock harness offline error on "${methodName}". Disable offline mode or retry.`
      );
    }

    if (config.failMethods.includes(methodName)) {
      record(false);
      throw new MockApiError(
        'FORCED_METHOD_FAILURE',
        methodName,
        `Mock harness forced failure on "${methodName}".`
      );
    }

    if (config.failNextCount > 0) {
      config = { ...config, failNextCount: config.failNextCount - 1 };
      record(false);
      throw new MockApiError(
        'SIMULATED_FAILURE',
        methodName,
        `Simulated transient failure on "${methodName}". Click Retry to test recovery.`
      );
    }

    if (config.errorRate > 0 && Math.random() < config.errorRate) {
      record(false);
      throw new MockApiError(
        'SIMULATED_FAILURE',
        methodName,
        `Simulated API error on "${methodName}" (errorRate=${config.errorRate}). Please retry.`
      );
    }

    try {
      const result = await fn();
      record(true);
      return result;
    } catch (err) {
      if (!isAbortError(err)) {
        record(false);
      }
      throw err;
    }
  }

  return {
    sourceMode: baseAdapter.sourceMode,
    disclaimer: baseAdapter.disclaimer,

    getCities: (opts) => run('getCities', () => baseAdapter.getCities(opts), opts?.signal),
    getDates: (opts) => run('getDates', () => baseAdapter.getDates(opts), opts?.signal),
    getMovies: (opts) => run('getMovies', () => baseAdapter.getMovies(opts), opts?.signal),
    getMovieBySlug: (slug, opts) =>
      run('getMovieBySlug', () => baseAdapter.getMovieBySlug(slug, opts), opts?.signal),
    getCinemasByCity: (location) =>
      run(
        'getCinemasByCity',
        () => baseAdapter.getCinemasByCity(location),
        typeof location === 'string' ? undefined : location.signal
      ),
    getCinemaById: (cinemaId, origin, opts) =>
      run(
        'getCinemaById',
        () => baseAdapter.getCinemaById(cinemaId, origin, opts),
        opts?.signal
      ),
    getShowtimeOffers: (params) =>
      run('getShowtimeOffers', () => baseAdapter.getShowtimeOffers(params), params.signal),
    getShowtimesByCity: (params) =>
      run('getShowtimesByCity', () => baseAdapter.getShowtimesByCity(params), params.signal),
    getShowtimesForCinema: (params) =>
      run(
        'getShowtimesForCinema',
        () => baseAdapter.getShowtimesForCinema(params),
        params.signal
      ),
    getDealsByCity: (cityId, locality, opts) =>
      run(
        'getDealsByCity',
        () => baseAdapter.getDealsByCity(cityId, locality, opts),
        opts?.signal
      ),
    search: (query, cityId, opts) =>
      run('search', () => baseAdapter.search(query, cityId, opts), opts?.signal),

    getHarnessConfig: () => ({ ...config, failMethods: [...config.failMethods] }),
    updateHarnessConfig: (patch) => {
      config = {
        ...config,
        ...patch,
        latencyMs:
          patch.latencyMs !== undefined
            ? Math.max(0, Math.round(patch.latencyMs))
            : config.latencyMs,
        errorRate: patch.errorRate !== undefined ? clamp(patch.errorRate, 0, 1) : config.errorRate,
        failNextCount:
          patch.failNextCount !== undefined
            ? Math.max(0, Math.round(patch.failNextCount))
            : config.failNextCount,
        failMethods: patch.failMethods ? [...patch.failMethods] : config.failMethods,
      };
      return { ...config, failMethods: [...config.failMethods] };
    },
    resetHarnessConfig: () => {
      config = { ...DEFAULT_CONFIG, failMethods: [] };
      return { ...config, failMethods: [] };
    },
    getCallLog: () => [...callLog],
    clearCallLog: () => {
      callLog.length = 0;
    },
  };
}
