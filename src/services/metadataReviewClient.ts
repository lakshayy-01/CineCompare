import { createAbortError } from './cinemaAdapter';
import type {
  AuditLogsResponse,
  CanonicalMoviesResponse,
  PendingReviewsResponse,
  ReviewDecisionRequest,
  ReviewDecisionResponse,
  ReviewErrorBody,
  ReviewHistoryFilter,
  ReviewHistoryResponse,
} from '../types/metadataReview';

const DEFAULT_TIMEOUT_MS = 8000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_RE = /^\d{1,20}$/;

export class MetadataReviewApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isUnauthorized: boolean;
  readonly isUnconfigured: boolean;

  constructor(options: { status: number; code: string; message: string }) {
    super(options.message);
    this.name = 'MetadataReviewApiError';
    this.status = options.status;
    this.code = options.code;
    this.isUnauthorized = options.status === 401;
    this.isUnconfigured = options.status === 501;
  }
}

interface ReviewRequestOptions {
  token: string;
  baseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function resolveReviewBaseUrl(baseUrl?: string): string {
  const rawBase = (baseUrl ?? import.meta.env?.VITE_API_BASE_URL ?? '/api').replace(/\/+$/, '');
  return `${rawBase}/review/tmdb`;
}

function redactToken(message: string, token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return message;
  return message.split(trimmed).join('[REDACTED]');
}

async function requestReviewApi<T extends { isDemo?: boolean }>(
  path: string,
  options: ReviewRequestOptions & {
    method: 'GET' | 'POST';
    params?: Record<string, string | number | undefined>;
    body?: unknown;
  }
): Promise<T> {
  const token = options.token.trim();
  if (!token) {
    throw new MetadataReviewApiError({
      status: 401,
      code: 'SESSION_REQUIRED',
      message: 'Sign in to access the manual review API.',
    });
  }

  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const base = resolveReviewBaseUrl(options.baseUrl);
  const url = new URL(`${base}${path}`, base.startsWith('http') ? undefined : 'http://localhost');
  if (options.params) {
    for (const [key, value] of Object.entries(options.params)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  const finalUrl = base.startsWith('http') ? url.toString() : `${url.pathname}${url.search}`;

  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (options.method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(finalUrl, {
      method: options.method,
      headers,
      body: options.method === 'POST' ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    if (!response.ok) {
      let body: ReviewErrorBody = {};
      try {
        body = (await response.json()) as ReviewErrorBody;
      } catch {
        // Keep safe fallback message below
      }
      const rawMsg = body.message || `Review API request failed with HTTP ${response.status}.`;
      throw new MetadataReviewApiError({
        status: response.status,
        code: body.error || `HTTP_${response.status}`,
        message: redactToken(rawMsg, token),
      });
    }

    const payload = (await response.json()) as T;
    if (!payload || typeof payload !== 'object' || payload.isDemo !== false) {
      throw new MetadataReviewApiError({
        status: 502,
        code: 'INVALID_REVIEW_PAYLOAD',
        message: 'Review API returned an unexpected response shape.',
      });
    }
    return payload;
  } catch (err) {
    if (err instanceof MetadataReviewApiError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw createAbortError();
      }
      throw new MetadataReviewApiError({
        status: 504,
        code: 'ETIMEDOUT',
        message: `Review API request timed out after ${timeoutMs}ms.`,
      });
    }
    throw new MetadataReviewApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: redactToken(
        (err as Error)?.message || 'Unable to reach manual review API.',
        token
      ),
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function fetchPendingReviews(
  options: ReviewRequestOptions & { limit?: number }
): Promise<PendingReviewsResponse> {
  const limit = options.limit ?? 50;
  return requestReviewApi<PendingReviewsResponse>('/pending', {
    ...options,
    method: 'GET',
    params: { limit },
  });
}

export function fetchCanonicalProviderMovies(
  options: ReviewRequestOptions & { query?: string; limit?: number }
): Promise<CanonicalMoviesResponse> {
  const trimmedQuery = (options.query ?? '').trim();
  if (trimmedQuery.length > 100) {
    return Promise.reject(
      new MetadataReviewApiError({
        status: 400,
        code: 'INVALID_QUERY',
        message: 'Search query must be at most 100 characters.',
      })
    );
  }
  const limit = options.limit ?? 25;
  return requestReviewApi<CanonicalMoviesResponse>('/canonical-movies', {
    ...options,
    method: 'GET',
    params: { q: trimmedQuery || undefined, limit },
  });
}

export function fetchReviewHistory(
  options: ReviewRequestOptions & { status?: ReviewHistoryFilter; limit?: number }
): Promise<ReviewHistoryResponse> {
  const status = options.status ?? 'all';
  const limit = options.limit ?? 50;
  return requestReviewApi<ReviewHistoryResponse>('/history', {
    ...options,
    method: 'GET',
    params: { status, limit },
  });
}

export function validateDecisionRequest(payload: ReviewDecisionRequest): ReviewDecisionRequest {
  if (!NUMERIC_ID_RE.test(payload.externalId)) {
    throw new MetadataReviewApiError({
      status: 400,
      code: 'INVALID_EXTERNAL_ID',
      message: 'External ID must be a numeric provider ID string.',
    });
  }
  if (payload.decision !== 'approve' && payload.decision !== 'reject') {
    throw new MetadataReviewApiError({
      status: 400,
      code: 'INVALID_DECISION',
      message: 'Decision must be approve or reject.',
    });
  }
  if (payload.decision === 'approve') {
    if (!payload.canonicalMovieId || !UUID_RE.test(payload.canonicalMovieId.trim())) {
      throw new MetadataReviewApiError({
        status: 400,
        code: 'INVALID_CANONICAL_MOVIE_ID',
        message: 'Select a valid provider canonical movie UUID before approving.',
      });
    }
  } else if (payload.canonicalMovieId !== null) {
    throw new MetadataReviewApiError({
      status: 400,
      code: 'INVALID_CANONICAL_MOVIE_ID',
      message: 'Rejected matches must not include a canonical movie ID.',
    });
  }
  const note = payload.reviewNote === null ? null : payload.reviewNote;
  if (note !== null && note.length > 500) {
    throw new MetadataReviewApiError({
      status: 400,
      code: 'INVALID_REVIEW_NOTE',
      message: 'Review note must be at most 500 characters.',
    });
  }
  return {
    providerName: payload.providerName?.trim() || 'tmdb',
    externalId: payload.externalId,
    decision: payload.decision,
    canonicalMovieId: payload.decision === 'approve' ? payload.canonicalMovieId!.trim() : null,
    reviewNote: note,
  };
}

export function submitReviewDecision(
  options: ReviewRequestOptions & { payload: ReviewDecisionRequest }
): Promise<ReviewDecisionResponse> {
  let validated: ReviewDecisionRequest;
  try {
    validated = validateDecisionRequest(options.payload);
  } catch (err) {
    return Promise.reject(err);
  }
  return requestReviewApi<ReviewDecisionResponse>('/decision', {
    ...options,
    method: 'POST',
    body: validated,
  });
}

export function fetchAuditLogs(
  options: ReviewRequestOptions & { action?: string; actorEmail?: string; limit?: number }
): Promise<AuditLogsResponse> {
  const trimmedEmail = (options.actorEmail ?? '').trim();
  if (trimmedEmail.length > 254) {
    return Promise.reject(
      new MetadataReviewApiError({
        status: 400,
        code: 'INVALID_EMAIL_FILTER',
        message: 'Actor email filter must be at most 254 characters.',
      })
    );
  }
  return requestReviewApi<AuditLogsResponse>('/audit-logs', {
    ...options,
    method: 'GET',
    params: {
      action: options.action?.trim() || undefined,
      actorEmail: trimmedEmail || undefined,
      limit: options.limit ?? 50,
    },
  });
}
