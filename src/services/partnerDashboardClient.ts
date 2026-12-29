import { createAbortError } from './cinemaAdapter';
import type {
  AdminPartnerAccount,
  AdminProviderCinemaOption,
  PartnerAssignedCinema,
  PartnerCinemaProfilePayload,
  PartnerShowtimePayload,
  PartnerSubmission,
  PartnerSubmissionStatus,
  PartnerSubmissionType,
  PartnerWorkspaceResponse,
} from '../types/partnerDashboard';

const DEFAULT_TIMEOUT_MS = 10_000;

export class PartnerApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isUnauthorized: boolean;
  readonly isSessionExpired: boolean;
  readonly isForbidden: boolean;
  readonly isUnconfigured: boolean;

  constructor(options: { status: number; code: string; message: string }) {
    super(options.message);
    this.name = 'PartnerApiError';
    this.status = options.status;
    this.code = options.code;
    this.isUnauthorized = options.status === 401;
    this.isSessionExpired = options.code === 'SESSION_EXPIRED';
    this.isForbidden = options.status === 403;
    this.isUnconfigured = options.status === 501;
  }
}

interface PartnerRequestOptions {
  baseUrl?: string;
  token: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function resolveApiBaseUrl(baseUrl?: string): string {
  return (baseUrl ?? import.meta.env?.VITE_API_BASE_URL ?? '/api').replace(/\/+$/, '');
}

function redactToken(message: string, token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return message;
  return message.split(trimmed).join('[REDACTED]');
}

async function requestPartnerApi<T>(
  path: string,
  options: PartnerRequestOptions & {
    method: 'GET' | 'POST';
    body?: unknown;
  }
): Promise<T> {
  const token = options.token.trim();
  if (!token) {
    throw new PartnerApiError({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Sign in to continue.',
    });
  }
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const endpoint = `${resolveApiBaseUrl(options.baseUrl)}${path}`;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (options.method === 'POST' && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(endpoint, {
      method: options.method,
      headers,
      body:
        options.method === 'POST' && options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
      signal: controller.signal,
    });

    if (!response.ok) {
      let body: { error?: string; message?: string } = {};
      try {
        body = (await response.json()) as { error?: string; message?: string };
      } catch {
        // Keep safe fallback message below
      }
      throw new PartnerApiError({
        status: response.status,
        code: body.error || `HTTP_${response.status}`,
        message: redactToken(
          body.message || `Partner request failed with HTTP ${response.status}.`,
          token
        ),
      });
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof PartnerApiError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      if (options.signal?.aborted && !timedOut) {
        throw createAbortError();
      }
      throw new PartnerApiError({
        status: 504,
        code: 'ETIMEDOUT',
        message: `Partner request timed out after ${timeoutMs}ms.`,
      });
    }
    throw new PartnerApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: redactToken((err as Error)?.message || 'Unable to reach partner service.', token),
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

// --- Partner endpoints (strictly scoped to assigned cinemas on backend) ---

export function fetchAssignedCinemas(options: PartnerRequestOptions) {
  return requestPartnerApi<{ items: PartnerAssignedCinema[]; sourceType: 'partner'; isDemo: false }>(
    '/partner/cinemas',
    { ...options, method: 'GET' }
  );
}

export function fetchCinemaWorkspace(options: PartnerRequestOptions & { cinemaId: string }) {
  return requestPartnerApi<PartnerWorkspaceResponse>(
    `/partner/cinemas/${encodeURIComponent(options.cinemaId)}/workspace`,
    { ...options, method: 'GET' }
  );
}

export function submitPartnerChange(
  options: PartnerRequestOptions & {
    cinemaId: string;
    submissionType: PartnerSubmissionType;
    targetSlotKey?: string | null;
    payload: PartnerCinemaProfilePayload | PartnerShowtimePayload;
    partnerNote?: string | null;
  }
) {
  return requestPartnerApi<{
    submission: PartnerSubmission;
    requiresAdminApproval: boolean;
    sourceType: 'partner';
    isDemo: false;
  }>(`/partner/cinemas/${encodeURIComponent(options.cinemaId)}/submissions`, {
    ...options,
    method: 'POST',
    body: {
      submissionType: options.submissionType,
      targetSlotKey: options.targetSlotKey ?? null,
      payload: options.payload,
      partnerNote: options.partnerNote ?? null,
    },
  });
}

export function updatePartnerSubmission(
  options: PartnerRequestOptions & {
    submissionId: string;
    payload: PartnerCinemaProfilePayload | PartnerShowtimePayload;
    partnerNote?: string | null;
  }
) {
  return requestPartnerApi<{
    submission: PartnerSubmission;
    requiresAdminApproval: boolean;
    sourceType: 'partner';
    isDemo: false;
  }>(`/partner/submissions/${encodeURIComponent(options.submissionId)}`, {
    ...options,
    method: 'POST',
    body: {
      payload: options.payload,
      partnerNote: options.partnerNote ?? null,
    },
  });
}

// --- Admin / Reviewer endpoints ---

export function fetchPartnerSubmissionsForReview(
  options: PartnerRequestOptions & {
    status?: 'all' | PartnerSubmissionStatus;
    limit?: number;
  }
) {
  const params = new URLSearchParams();
  params.set('status', options.status ?? 'pending');
  if (options.limit) params.set('limit', String(options.limit));
  return requestPartnerApi<{
    items: PartnerSubmission[];
    status: string;
    sourceType: 'partner';
    isDemo: false;
  }>(`/admin/partners/submissions?${params.toString()}`, { ...options, method: 'GET' });
}

export function decidePartnerSubmission(
  options: PartnerRequestOptions & {
    submissionId: string;
    decision: 'approve' | 'reject';
    reviewNote: string | null;
  }
) {
  return requestPartnerApi<{
    submission: PartnerSubmission;
    sourceType: 'partner';
    isDemo: false;
  }>(`/admin/partners/submissions/${encodeURIComponent(options.submissionId)}/decision`, {
    ...options,
    method: 'POST',
    body: {
      decision: options.decision,
      reviewNote: options.reviewNote,
    },
  });
}

export function fetchPartnerAccounts(options: PartnerRequestOptions) {
  return requestPartnerApi<{ items: AdminPartnerAccount[]; isDemo: false }>(
    '/admin/partners/users',
    { ...options, method: 'GET' }
  );
}

export function fetchAdminProviderCinemas(options: PartnerRequestOptions) {
  return requestPartnerApi<{ items: AdminProviderCinemaOption[]; dataSource: 'provider'; isDemo: false }>(
    '/admin/partners/cinemas',
    { ...options, method: 'GET' }
  );
}

export function createPartnerAccountApi(
  options: PartnerRequestOptions & {
    email: string;
    displayName: string;
    password: string;
    cinemaIds: string[];
  }
) {
  return requestPartnerApi<{ user: AdminPartnerAccount; isDemo: false }>(
    '/admin/partners/users',
    {
      ...options,
      method: 'POST',
      body: {
        email: options.email,
        displayName: options.displayName,
        password: options.password,
        cinemaIds: options.cinemaIds,
      },
    }
  );
}

export function setPartnerAccountActive(
  options: PartnerRequestOptions & { userId: string; isActive: boolean }
) {
  return requestPartnerApi<{ id: string; email: string; isActive: boolean; revokedSessions: number }>(
    `/admin/partners/users/${encodeURIComponent(options.userId)}/status`,
    {
      ...options,
      method: 'POST',
      body: { isActive: options.isActive },
    }
  );
}

export function assignPartnerCinemaApi(
  options: PartnerRequestOptions & { userId: string; cinemaId: string }
) {
  return requestPartnerApi<{ assignment: { userId: string; cinemaId: string; cinemaName: string; isActive: boolean }; isDemo: false }>(
    '/admin/partners/assignments',
    {
      ...options,
      method: 'POST',
      body: { userId: options.userId, cinemaId: options.cinemaId },
    }
  );
}

export function unassignPartnerCinemaApi(
  options: PartnerRequestOptions & { userId: string; cinemaId: string }
) {
  return requestPartnerApi<{ userId: string; cinemaId: string; unassigned: boolean }>(
    '/admin/partners/assignments/remove',
    {
      ...options,
      method: 'POST',
      body: { userId: options.userId, cinemaId: options.cinemaId },
    }
  );
}
