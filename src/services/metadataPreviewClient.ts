import { createAbortError } from './cinemaAdapter';
import type {
  MetadataPreviewErrorBody,
  MetadataPreviewResponse,
} from '../types/metadataPreview';

export class MetadataPreviewError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isUnconfigured: boolean;
  readonly isStale: boolean;
  readonly fetchedAt: string | null;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    isStale?: boolean;
    fetchedAt?: string | null;
  }) {
    super(options.message);
    this.name = 'MetadataPreviewError';
    this.status = options.status;
    this.code = options.code;
    this.isUnconfigured = options.status === 501;
    this.isStale = options.isStale ?? true;
    this.fetchedAt = options.fetchedAt ?? null;
  }
}

export interface FetchMetadataPreviewOptions {
  baseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 8000;

function resolvePreviewUrl(baseUrl?: string): string {
  const rawBase = (baseUrl ?? import.meta.env?.VITE_API_BASE_URL ?? '/api').replace(/\/+$/, '');
  return `${rawBase}/preview/tmdb/movies`;
}

/**
 * Fetches read-only external movie metadata from the CineCompare backend proxy.
 * - Never sends or references any TMDB secret in the browser.
 * - Never falls back to demo movies when unconfigured (501) or failing.
 * - Preserves `isStale` and previous `fetchedAt` from error responses honestly.
 */
export async function fetchMetadataPreview(
  options: FetchMetadataPreviewOptions = {}
): Promise<MetadataPreviewResponse> {
  const { signal: externalSignal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const endpoint = resolvePreviewUrl(options.baseUrl);
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      let body: MetadataPreviewErrorBody = {};
      try {
        body = (await response.json()) as MetadataPreviewErrorBody;
      } catch {
        // Keep safe defaults below
      }
      throw new MetadataPreviewError({
        status: response.status,
        code: body.error || `HTTP_${response.status}`,
        message: body.message || `Metadata preview request failed with HTTP ${response.status}.`,
        isStale: body.isStale ?? true,
        fetchedAt: body.fetchedAt ?? null,
      });
    }

    const payload = (await response.json()) as MetadataPreviewResponse;
    if (!payload || !Array.isArray(payload.movies) || payload.isDemo !== false) {
      throw new MetadataPreviewError({
        status: 502,
        code: 'INVALID_PREVIEW_PAYLOAD',
        message: 'Metadata preview returned an unexpected response shape.',
        isStale: true,
        fetchedAt: null,
      });
    }

    return payload;
  } catch (err) {
    if (err instanceof MetadataPreviewError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw createAbortError();
      }
      throw new MetadataPreviewError({
        status: 504,
        code: 'ETIMEDOUT',
        message: `Metadata preview timed out after ${timeoutMs}ms.`,
        isStale: true,
        fetchedAt: null,
      });
    }
    throw new MetadataPreviewError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: (err as Error)?.message || 'Unable to reach metadata preview endpoint.',
      isStale: true,
      fetchedAt: null,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
