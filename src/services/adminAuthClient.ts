import { createAbortError } from './cinemaAdapter';
import type {
  AdminLoginRequest,
  AdminLoginResponse,
  AdminLogoutResponse,
  AdminRole,
  AdminSessionInfoResponse,
  RevokeSessionsResponse,
  ReviewErrorBody,
} from '../types/metadataReview';

const DEFAULT_TIMEOUT_MS = 8000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_ROLES = new Set<AdminRole>(['viewer', 'reviewer', 'admin', 'cinema_partner']);

export class AdminAuthApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly isUnauthorized: boolean;
  readonly isSessionExpired: boolean;
  readonly isUnconfigured: boolean;
  readonly retryAfterSeconds: number | null;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    retryAfterSeconds?: number | null;
  }) {
    super(options.message);
    this.name = 'AdminAuthApiError';
    this.status = options.status;
    this.code = options.code;
    this.isUnauthorized = options.status === 401;
    this.isSessionExpired = options.code === 'SESSION_EXPIRED';
    this.isUnconfigured = options.status === 501;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
  }
}

interface AuthRequestOptions {
  baseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function resolveAuthBaseUrl(baseUrl?: string): string {
  const rawBase = (baseUrl ?? import.meta.env?.VITE_API_BASE_URL ?? '/api').replace(/\/+$/, '');
  return `${rawBase}/auth/admin`;
}

function redactSecret(message: string, secret?: string): string {
  const trimmed = secret?.trim();
  if (!trimmed) return message;
  return message.split(trimmed).join('[REDACTED]');
}

function isValidAdminUser(user: unknown): boolean {
  if (!user || typeof user !== 'object') return false;
  const candidate = user as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim().length > 0 &&
    typeof candidate.email === 'string' &&
    candidate.email.trim().length > 0 &&
    typeof candidate.displayName === 'string' &&
    typeof candidate.role === 'string' &&
    VALID_ROLES.has(candidate.role as AdminRole)
  );
}

async function requestAuthApi<T>(
  path: string,
  options: AuthRequestOptions & {
    method: 'GET' | 'POST';
    token?: string;
    body?: unknown;
    sensitiveValue?: string;
  }
): Promise<T> {
  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    throw createAbortError();
  }

  const endpoint = `${resolveAuthBaseUrl(options.baseUrl)}${path}`;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = options.token?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.method === 'POST' && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const secretToRedact = options.sensitiveValue ?? token;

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
      let body: ReviewErrorBody = {};
      try {
        body = (await response.json()) as ReviewErrorBody;
      } catch {
        // Keep safe fallback message below
      }
      const retryHeader = response.headers.get('Retry-After');
      const retryAfterSeconds =
        retryHeader && /^\d+$/.test(retryHeader.trim()) ? Number(retryHeader.trim()) : null;
      const rawMessage = body.message || `Authentication request failed with HTTP ${response.status}.`;
      throw new AdminAuthApiError({
        status: response.status,
        code: body.error || `HTTP_${response.status}`,
        message: redactSecret(rawMessage, secretToRedact),
        retryAfterSeconds,
      });
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof AdminAuthApiError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw createAbortError();
      }
      throw new AdminAuthApiError({
        status: 504,
        code: 'ETIMEDOUT',
        message: `Authentication request timed out after ${timeoutMs}ms.`,
      });
    }
    throw new AdminAuthApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: redactSecret(
        (err as Error)?.message || 'Unable to reach authentication service.',
        secretToRedact
      ),
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Authenticates an admin/reviewer account via POST /api/auth/admin/login.
 * Returns an opaque session token to be kept strictly in React memory.
 */
export async function loginAdmin(
  options: AuthRequestOptions & { credentials: AdminLoginRequest }
): Promise<AdminLoginResponse> {
  const email = options.credentials.email.trim().toLowerCase();
  const password = options.credentials.password;

  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new AdminAuthApiError({
      status: 400,
      code: 'INVALID_EMAIL',
      message: 'Enter a valid email address.',
    });
  }
  if (!password || password.length > 256) {
    throw new AdminAuthApiError({
      status: 400,
      code: 'INVALID_PASSWORD',
      message: 'Enter your password.',
    });
  }

  const payload = await requestAuthApi<AdminLoginResponse>('/login', {
    ...options,
    method: 'POST',
    body: { email, password },
    sensitiveValue: password,
  });

  if (
    !payload ||
    typeof payload.token !== 'string' ||
    !payload.token.trim() ||
    typeof payload.expiresAt !== 'string' ||
    !isValidAdminUser(payload.user)
  ) {
    throw new AdminAuthApiError({
      status: 502,
      code: 'INVALID_AUTH_PAYLOAD',
      message: 'Authentication service returned an unexpected session response.',
    });
  }

  return payload;
}

export async function fetchAdminSession(
  options: AuthRequestOptions & { token: string }
): Promise<AdminSessionInfoResponse> {
  const token = options.token.trim();
  if (!token) {
    throw new AdminAuthApiError({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Sign in to continue.',
    });
  }
  const payload = await requestAuthApi<AdminSessionInfoResponse>('/me', {
    ...options,
    method: 'GET',
    token,
  });
  if (!payload || !isValidAdminUser(payload.user) || !payload.session?.expiresAt) {
    throw new AdminAuthApiError({
      status: 502,
      code: 'INVALID_AUTH_PAYLOAD',
      message: 'Authentication service returned an unexpected session response.',
    });
  }
  return payload;
}

export async function logoutAdmin(
  options: AuthRequestOptions & { token: string }
): Promise<AdminLogoutResponse> {
  const token = options.token.trim();
  if (!token) {
    return { loggedOut: false };
  }
  return requestAuthApi<AdminLogoutResponse>('/logout', {
    ...options,
    method: 'POST',
    token,
  });
}

export async function revokeAdminSessions(
  options: AuthRequestOptions & { token: string; userId?: string | null }
): Promise<RevokeSessionsResponse> {
  const token = options.token.trim();
  if (!token) {
    throw new AdminAuthApiError({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Sign in to continue.',
    });
  }
  const targetUserId =
    options.userId === undefined || options.userId === null || options.userId.trim() === ''
      ? null
      : options.userId.trim();
  if (targetUserId !== null && !UUID_RE.test(targetUserId)) {
    throw new AdminAuthApiError({
      status: 400,
      code: 'INVALID_USER_ID',
      message: 'Target user ID must be a valid UUID.',
    });
  }
  return requestAuthApi<RevokeSessionsResponse>('/revoke-sessions', {
    ...options,
    method: 'POST',
    token,
    body: { userId: targetUserId },
  });
}
