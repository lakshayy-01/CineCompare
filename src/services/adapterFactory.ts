import type { CinemaDataAdapter } from './cinemaAdapter';
import { demoAdapter } from './demoAdapter';
import { createHttpCinemaAdapter } from './httpAdapter';
import { createMockHarnessAdapter, type MockHarnessAdapter } from './mockHarness';

export type DataAdapterMode = 'demo' | 'mock-harness' | 'http-proxy';

function parseEnvNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const rawMode = (import.meta.env?.VITE_DATA_ADAPTER_MODE ?? 'demo') as DataAdapterMode;
const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL ?? '/api';
const latencyMs = parseEnvNumber(import.meta.env?.VITE_MOCK_LATENCY_MS, 0);
const errorRate = parseEnvNumber(import.meta.env?.VITE_MOCK_ERROR_RATE, 0);

/**
 * Single runtime adapter selector for the entire frontend.
 * - `demo` (default): instant illustrative demo data (zero latency/errors).
 * - `mock-harness`: wraps demoAdapter with artificial latency/error injection.
 * - `http-proxy`: calls the backend proxy skeleton (returns 501 until authorized APIs exist).
 */
export const mockHarnessAdapter: MockHarnessAdapter = createMockHarnessAdapter(demoAdapter, {
  latencyMs,
  errorRate,
});

export function resolveAdapter(mode: DataAdapterMode = rawMode): CinemaDataAdapter {
  switch (mode) {
    case 'mock-harness':
      return mockHarnessAdapter;
    case 'http-proxy':
      return createHttpCinemaAdapter({ baseUrl: apiBaseUrl });
    case 'demo':
    default:
      return demoAdapter;
  }
}

export const activeAdapterMode: DataAdapterMode = rawMode;
export const activeAdapter: CinemaDataAdapter = resolveAdapter(rawMode);

// Expose dev-only runtime harness control in browser console for manual QA
if (import.meta.env?.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__cineCompareHarness = mockHarnessAdapter;
}
