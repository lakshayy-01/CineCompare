import http from 'node:http';
import { isIP } from 'node:net';
import { URL } from 'node:url';
import { ALLOWED_AUDIT_ACTIONS, createAuditLogService } from './auth/auditLog.mjs';
import { hashClientIp } from './auth/passwords.mjs';
import {
  AuthError,
  createAdminAuthService,
  hasPermission,
} from './auth/sessionService.mjs';
import { createDbPool, resolveDbDataScope } from './db/client.mjs';
import { createCinemaDbRepository } from './db/repository.mjs';
import {
  createPartnerIntegrationService,
  PartnerIntegrationError,
} from './partners/integrationService.mjs';
import { createPartnerService, PartnerError } from './partners/partnerService.mjs';
import { createTmdbMovieMatchReview } from './providers/tmdb/matching.mjs';
import {
  createTmdbMetadataConnector,
  TmdbConfigError,
  TmdbRequestError,
} from './sync/connectors/tmdbConnector.mjs';
import { sanitizeErrorMessage } from './sync/contracts.mjs';

/**
 * CineCompare Backend Proxy Skeleton (Node.js HTTP server).
 *
 * Purpose:
 * - Establishes the exact REST contract matching `src/services/httpAdapter.ts`
 *   and `src/services/cinemaAdapter.ts`.
 * - Keeps future authorized cinema API keys and DATABASE_URL strictly server-side.
 * - Default (no DATABASE_URL): returns HTTP 501 (PROVIDER_NOT_CONFIGURED) for all
 *   11 data endpoints — never invents live cinema data.
 * - Optional DB mode (when DATABASE_URL is explicitly configured): serves reads
 *   exclusively from PostgreSQL scoped to CINECOMPARE_DB_DATA_SCOPE ('demo'|'provider').
 *   Never falls back between demo and provider datasets.
 */

const PORT = Number(process.env.CINECOMPARE_PROXY_PORT || 8787);
const ALLOWED_ORIGIN = process.env.CINECOMPARE_ALLOWED_ORIGIN || 'http://localhost:5173';
const PROVIDER_NAME = process.env.CINECOMPARE_PROVIDER_NAME || '';
const MAX_REQUEST_URL_LENGTH = 2048;
const DEFAULT_TMDB_PREVIEW_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_REVIEW_BODY_BYTES = 16 * 1024;
const MAX_PARTNER_BODY_BYTES = 32 * 1024;
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,64}$/i;
const NUMERIC_EXTERNAL_ID_RE = /^\d{1,20}$/;
const ALLOWED_DECISION_KEYS = new Set([
  'providerName',
  'externalId',
  'decision',
  'canonicalMovieId',
  'reviewNote',
]);
const ALLOWED_LOGIN_KEYS = new Set(['email', 'password']);
const ALLOWED_REVOKE_KEYS = new Set(['userId']);

function resolvePositiveInteger(raw, fallback) {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function normalizeIp(value) {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (candidate.startsWith('::ffff:')) {
    const mappedIpv4 = candidate.slice('::ffff:'.length);
    if (isIP(mappedIpv4) === 4) return mappedIpv4;
  }
  return isIP(candidate) ? candidate : null;
}

function parseTrustedProxyIps(value) {
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return new Set(entries.map(normalizeIp).filter(Boolean));
}

function resolveClientIp(req, trustedProxyIps) {
  const peer = normalizeIp(req.socket?.remoteAddress) || 'unknown';
  if (peer === 'unknown' || !trustedProxyIps.has(peer)) return peer;

  const forwardedHeader = req.headers?.['x-forwarded-for'];
  if (typeof forwardedHeader !== 'string') return peer;

  const forwardedIps = forwardedHeader.split(',').map(normalizeIp);
  if (forwardedIps.length === 0 || forwardedIps.some((ip) => !ip)) return peer;

  // Walk from the directly connected proxy toward the client. This ignores
  // attacker-supplied entries to the left of the first untrusted hop.
  const chain = [...forwardedIps, peer];
  let index = chain.length - 1;
  while (index > 0 && trustedProxyIps.has(chain[index])) index -= 1;
  return chain[index] || peer;
}

function parseAllowedOrigins(value) {
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return new Set(entries.map((item) => String(item).trim()).filter((item) => item && item !== '*'));
}

function buildSecurityHeaders({ enableHsts = false } = {}) {
  const headers = {
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  };
  if (enableHsts) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function resolveCorsHeaders(req, allowedOrigins, allowMethods, allowHeaders) {
  const rawOrigin = req?.headers?.origin;
  const origin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  const hasOrigin = origin.length > 0;
  const originAllowed = !hasOrigin || allowedOrigins.has(origin);

  const corsHeaders = {
    'Access-Control-Allow-Methods': allowMethods,
    'Access-Control-Allow-Headers': allowHeaders,
  };
  if (hasOrigin && originAllowed) {
    corsHeaders['Access-Control-Allow-Origin'] = origin;
  } else if (!hasOrigin && allowedOrigins.size === 1) {
    corsHeaders['Access-Control-Allow-Origin'] = [...allowedOrigins][0];
  }
  return { originAllowed, hasOrigin, corsHeaders };
}

function extractBearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/);
  if (!match) return null;
  const token = match[1].trim();
  return token ? token : null;
}

function parseBoundedLimit(raw, defaultValue, maxValue) {
  if (raw === null || raw === '') return { ok: true, value: defaultValue };
  if (!/^\d+$/.test(raw)) return { ok: false, value: null };
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maxValue) {
    return { ok: false, value: null };
  }
  return { ok: true, value: parsed };
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`Request body must not exceed ${maxBytes} bytes.`);
    this.name = 'PayloadTooLargeError';
  }
}

class InvalidJsonBodyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

function readJsonBody(req, maxBytes = MAX_REVIEW_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(new PayloadTooLargeError(maxBytes));
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (totalBytes === 0) {
        reject(new InvalidJsonBodyError('Request body must be a JSON object.'));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new InvalidJsonBodyError('Request body must be a JSON object.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new InvalidJsonBodyError('Request body contains invalid JSON.'));
      }
    });

    req.on('error', () => {
      fail(new InvalidJsonBodyError('Unable to read request body.'));
    });
  });
}

function validateDecisionPayload(body) {
  for (const key of Object.keys(body)) {
    if (!ALLOWED_DECISION_KEYS.has(key)) {
      return { ok: false, message: `Unexpected field "${key}" in decision payload.` };
    }
  }

  const providerNameRaw = body.providerName === undefined ? 'tmdb' : body.providerName;
  if (typeof providerNameRaw !== 'string' || !PROVIDER_NAME_RE.test(providerNameRaw.trim())) {
    return { ok: false, message: 'providerName must be an alphanumeric identifier (1-64 chars).' };
  }
  const providerName = providerNameRaw.trim();

  if (typeof body.externalId !== 'string' || !NUMERIC_EXTERNAL_ID_RE.test(body.externalId)) {
    return { ok: false, message: 'externalId must be a numeric provider ID string.' };
  }

  if (body.decision !== 'approve' && body.decision !== 'reject') {
    return { ok: false, message: 'decision must be "approve" or "reject".' };
  }

  const canonicalRaw = body.canonicalMovieId === undefined ? null : body.canonicalMovieId;
  if (body.decision === 'approve') {
    if (typeof canonicalRaw !== 'string' || !UUID_RE.test(canonicalRaw.trim())) {
      return {
        ok: false,
        message: 'canonicalMovieId must be a valid UUID when decision is "approve".',
      };
    }
  } else if (canonicalRaw !== null) {
    return {
      ok: false,
      message: 'canonicalMovieId must be null when decision is "reject".',
    };
  }

  const reviewNoteRaw = body.reviewNote === undefined ? null : body.reviewNote;
  if (reviewNoteRaw !== null && (typeof reviewNoteRaw !== 'string' || reviewNoteRaw.length > 500)) {
    return {
      ok: false,
      message: 'reviewNote must be null or a string up to 500 characters.',
    };
  }

  return {
    ok: true,
    value: {
      providerName,
      externalId: body.externalId,
      decision: body.decision,
      canonicalMovieId: body.decision === 'approve' ? canonicalRaw.trim() : null,
      reviewNote: reviewNoteRaw,
    },
  };
}

function validateLoginPayload(body) {
  for (const key of Object.keys(body)) {
    if (!ALLOWED_LOGIN_KEYS.has(key)) {
      return { ok: false, message: `Unexpected field "${key}" in login payload.` };
    }
  }
  if (typeof body.email !== 'string' || !body.email.trim() || body.email.trim().length > 254) {
    return { ok: false, message: 'A valid email string is required.' };
  }
  if (typeof body.password !== 'string' || body.password.length === 0 || body.password.length > 256) {
    return { ok: false, message: 'A valid password string is required.' };
  }
  return { ok: true, value: { email: body.email.trim().toLowerCase(), password: body.password } };
}

function validateRevokePayload(body) {
  for (const key of Object.keys(body)) {
    if (!ALLOWED_REVOKE_KEYS.has(key)) {
      return { ok: false, message: `Unexpected field "${key}" in revoke payload.` };
    }
  }
  if (body.userId === undefined || body.userId === null) {
    return { ok: true, value: { userId: null } };
  }
  if (typeof body.userId !== 'string' || !UUID_RE.test(body.userId.trim())) {
    return { ok: false, message: 'userId must be a valid UUID when provided.' };
  }
  return { ok: true, value: { userId: body.userId.trim() } };
}

function unconfiguredPayload(endpoint, query) {
  return {
    error: 'PROVIDER_NOT_CONFIGURED',
    endpoint,
    query: Object.fromEntries(query.entries()),
    message:
      'No authorized cinema API provider or DATABASE_URL is configured on this proxy skeleton yet. Connect a licensed partner adapter or explicitly configure DATABASE_URL server-side before switching VITE_DATA_ADAPTER_MODE=http-proxy.',
    timestamp: new Date().toISOString(),
  };
}

function parseCoords(query) {
  const latRaw = query.get('lat');
  const lngRaw = query.get('lng');
  if (latRaw === null || lngRaw === null || latRaw === '' || lngRaw === '') return undefined;
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  return { lat, lng };
}

function parseOrigin(query) {
  const coordinates = parseCoords(query);
  const originLabel = query.get('originLabel') || undefined;
  if (!coordinates && !originLabel) return undefined;
  return { coordinates, originLabel };
}

function isValidIsoDate(val) {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

/**
 * Creates the HTTP server. Pass `{ repository }` for testing or optional DB mode;
 * otherwise automatically enables DB mode ONLY when `DATABASE_URL` is non-empty.
 */
export function createProxyServer(options = {}) {
  let pool = null;
  let repository = options.repository ?? null;
  let matchingService = options.matchingService ?? null;
  let auditLogService = options.auditLogService ?? null;
  let authService = options.authService ?? null;
  let partnerService = options.partnerService ?? null;
  let partnerIntegrationService = options.partnerIntegrationService ?? null;
  let dbInitError = null;
  let dbScope = null;
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins ?? ALLOWED_ORIGIN);
  const enableHsts =
    options.enableHsts ??
    String(process.env.CINECOMPARE_ENABLE_HSTS ?? '').trim().toLowerCase() === 'true';
  const ipHashSalt = options.ipHashSalt ?? process.env.CINECOMPARE_AUTH_IP_HASH_SALT ?? '';
  const baseSecurityHeaders = buildSecurityHeaders({ enableHsts });

  const rateLimitMax = resolvePositiveInteger(
    options.rateLimitMax ?? process.env.CINECOMPARE_RATE_LIMIT_MAX,
    120
  );
  const reviewRateLimitMax = resolvePositiveInteger(
    options.reviewRateLimitMax ?? process.env.CINECOMPARE_REVIEW_RATE_LIMIT_MAX,
    30
  );
  const authRateLimitMax = resolvePositiveInteger(
    options.authRateLimitMax ?? process.env.CINECOMPARE_AUTH_RATE_LIMIT_MAX,
    10
  );
  const rateLimitWindowMs = resolvePositiveInteger(
    options.rateLimitWindowMs ?? process.env.CINECOMPARE_RATE_LIMIT_WINDOW_MS,
    60_000
  );
  const trustedProxyIps = parseTrustedProxyIps(
    options.trustedProxyIps ?? process.env.CINECOMPARE_TRUSTED_PROXY_IPS
  );
  const rateLimitBuckets = new Map();
  const reviewRateLimitBuckets = new Map();
  const authRateLimitBuckets = new Map();

  function sendJsonForReq(req, res, statusCode, payload, extraHeaders = {}, cors = null) {
    const { corsHeaders } = resolveCorsHeaders(
      req,
      allowedOrigins,
      cors?.methods ?? 'GET, OPTIONS',
      cors?.headers ?? 'Content-Type, Accept'
    );
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      ...baseSecurityHeaders,
      ...corsHeaders,
      ...extraHeaders,
    });
    res.end(JSON.stringify(payload, null, 2));
  }

  function sendOptionsForReq(
    req,
    res,
    allowMethods = 'GET, OPTIONS',
    allowHeaders = 'Content-Type, Accept'
  ) {
    const { originAllowed, corsHeaders } = resolveCorsHeaders(
      req,
      allowedOrigins,
      allowMethods,
      allowHeaders
    );
    res.writeHead(originAllowed ? 204 : 403, {
      ...baseSecurityHeaders,
      ...corsHeaders,
    });
    res.end();
  }

  function consumeBucket(buckets, maxRequests, req, now = Date.now()) {
    // Forwarded client IPs are accepted only when the direct peer is allowlisted.
    const key = resolveClientIp(req, trustedProxyIps);
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + rateLimitWindowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    // Bound memory use if the service receives many distinct peer addresses.
    if (buckets.size > 10_000) {
      for (const [address, entry] of buckets) {
        if (now >= entry.resetAt) buckets.delete(address);
      }
      if (buckets.size > 10_000) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== key) buckets.delete(oldestKey);
      }
    }

    return {
      allowed: bucket.count <= maxRequests,
      remaining: Math.max(0, maxRequests - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  function consumeRateLimit(req, now = Date.now()) {
    return consumeBucket(rateLimitBuckets, rateLimitMax, req, now);
  }

  function consumeReviewRateLimit(req, now = Date.now()) {
    return consumeBucket(reviewRateLimitBuckets, reviewRateLimitMax, req, now);
  }

  function consumeAuthRateLimit(req, now = Date.now()) {
    return consumeBucket(authRateLimitBuckets, authRateLimitMax, req, now);
  }

  const tmdbConnector = options.tmdbConnector ?? createTmdbMetadataConnector();
  const tmdbCacheTtlMs =
    Number.isFinite(options.tmdbCacheTtlMs) && options.tmdbCacheTtlMs >= 0
      ? Math.round(options.tmdbCacheTtlMs)
      : DEFAULT_TMDB_PREVIEW_CACHE_TTL_MS;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  let tmdbPreviewCache = null; // { catalog, fetchedAtMs }

  if (!repository && options.autoConnectDb !== false && process.env.DATABASE_URL?.trim()) {
    try {
      dbScope = resolveDbDataScope(options.dataSource);
      pool = createDbPool();
      repository = createCinemaDbRepository(pool, { dataSource: dbScope });
      if (!matchingService) {
        matchingService = createTmdbMovieMatchReview({ pool });
      }
      if (!auditLogService) {
        auditLogService = createAuditLogService({ pool });
      }
      if (!authService) {
        authService = createAdminAuthService({
          pool,
          auditLog: auditLogService,
          ipHashSalt,
          nowFn,
        });
      }
      if (!partnerService) {
        partnerService = createPartnerService({
          pool,
          authService,
          auditLog: auditLogService,
        });
      }
      if (!partnerIntegrationService) {
        partnerIntegrationService = createPartnerIntegrationService({
          pool,
          auditLog: auditLogService,
          nowFn,
        });
      }
    } catch (err) {
      dbInitError = err instanceof Error ? err.message : 'Database initialization error.';
    }
  } else if (repository) {
    dbScope = repository.dataSource ?? resolveDbDataScope(options.dataSource);
  }

  const server = http.createServer(async (req, res) => {
    const sendJson = (r, code, payload, extra = {}) => sendJsonForReq(req, r, code, payload, extra);
    const sendOptions = (r, methods, headers) => sendOptionsForReq(req, r, methods, headers);

    try {
      if (!req.url || !req.method) {
        sendJson(res, 400, { error: 'BAD_REQUEST', message: 'Invalid HTTP request.' });
        return;
      }

      if (req.url.length > MAX_REQUEST_URL_LENGTH) {
        sendJson(res, 414, {
          error: 'URI_TOO_LONG',
          message: `Request URL must not exceed ${MAX_REQUEST_URL_LENGTH} characters.`,
        });
        return;
      }

      const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const pathname = parsedUrl.pathname;
      const q = parsedUrl.searchParams;
      const isReviewRoute = pathname.startsWith('/api/review/tmdb/');
      const isAuthRoute = pathname.startsWith('/api/auth/admin/');
      const isPartnerRoute = pathname.startsWith('/api/partner/');
      const isAdminPartnerRoute = pathname.startsWith('/api/admin/partners/');
      const isPartnerIntegrationRoute =
        pathname === '/api/admin/partner-integrations' ||
        pathname.startsWith('/api/admin/partner-integrations/');
      const protectedCors = {
        methods: 'GET, POST, OPTIONS',
        headers: 'Content-Type, Accept, Authorization',
      };

      // CORS preflight is not an application data request. It still receives
      // strict origin validation and baseline security headers.
      if (req.method === 'OPTIONS') {
        if (
          pathname === '/api/review/tmdb/decision' ||
          pathname === '/api/auth/admin/login' ||
          pathname === '/api/auth/admin/logout' ||
          pathname === '/api/auth/admin/revoke-sessions'
        ) {
          sendOptions(res, 'POST, OPTIONS', 'Content-Type, Accept, Authorization');
        } else if (isPartnerRoute || isAdminPartnerRoute || isPartnerIntegrationRoute) {
          sendOptions(res, 'GET, POST, OPTIONS', 'Content-Type, Accept, Authorization');
        } else if (isReviewRoute || isAuthRoute) {
          sendOptions(res, 'GET, OPTIONS', 'Content-Type, Accept, Authorization');
        } else {
          sendOptions(res);
        }
        return;
      }

      // Reject state-changing browser requests from origins outside the allowlist.
      if (req.method !== 'GET') {
        const originCheck = resolveCorsHeaders(
          req,
          allowedOrigins,
          protectedCors.methods,
          protectedCors.headers
        );
        if (originCheck.hasOrigin && !originCheck.originAllowed) {
          sendJsonForReq(
            req,
            res,
            403,
            { error: 'ORIGIN_NOT_ALLOWED', message: 'Cross-origin request denied.' },
            {},
            protectedCors
          );
          return;
        }
      }

      const rate = consumeRateLimit(req);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            error: 'RATE_LIMITED',
            message: 'Too many requests. Please retry after the indicated delay.',
          },
          {
            'Retry-After': String(rate.retryAfterSeconds),
            'X-RateLimit-Limit': String(rateLimitMax),
            'X-RateLimit-Remaining': '0',
          }
        );
        return;
      }

      // DB-backed admin authentication endpoints (opaque in-memory bearer tokens, zero static fallback).
      if (isAuthRoute) {
        const authCors = {
          methods: pathname === '/api/auth/admin/me' ? 'GET, OPTIONS' : 'POST, OPTIONS',
          headers: 'Content-Type, Accept, Authorization',
        };
        const isLoginRoute = pathname === '/api/auth/admin/login';
        const isLogoutRoute = pathname === '/api/auth/admin/logout';
        const isMeRoute = pathname === '/api/auth/admin/me';
        const isRevokeRoute = pathname === '/api/auth/admin/revoke-sessions';

        if (!isLoginRoute && !isLogoutRoute && !isMeRoute && !isRevokeRoute) {
          sendJsonForReq(
            req,
            res,
            404,
            { error: 'NOT_FOUND', path: pathname, message: 'Unknown auth endpoint.' },
            {},
            authCors
          );
          return;
        }

        if (isMeRoute && req.method !== 'GET') {
          sendJsonForReq(
            req,
            res,
            405,
            { error: 'METHOD_NOT_ALLOWED', message: 'Session info endpoint supports GET only.' },
            { Allow: 'GET, OPTIONS' },
            authCors
          );
          return;
        }
        if (!isMeRoute && req.method !== 'POST') {
          sendJsonForReq(
            req,
            res,
            405,
            { error: 'METHOD_NOT_ALLOWED', message: 'Auth endpoint supports POST only.' },
            { Allow: 'POST, OPTIONS' },
            authCors
          );
          return;
        }

        if (isLoginRoute) {
          const authRate = consumeAuthRateLimit(req);
          if (!authRate.allowed) {
            sendJsonForReq(
              req,
              res,
              429,
              {
                error: 'RATE_LIMITED',
                message: 'Too many login attempts. Please retry after the indicated delay.',
              },
              {
                'Retry-After': String(authRate.retryAfterSeconds),
                'X-RateLimit-Limit': String(authRateLimitMax),
                'X-RateLimit-Remaining': '0',
              },
              authCors
            );
            return;
          }
        } else {
          const reviewRate = consumeReviewRateLimit(req);
          if (!reviewRate.allowed) {
            sendJsonForReq(
              req,
              res,
              429,
              {
                error: 'RATE_LIMITED',
                message: 'Too many auth requests. Please retry after the indicated delay.',
              },
              {
                'Retry-After': String(reviewRate.retryAfterSeconds),
                'X-RateLimit-Limit': String(reviewRateLimitMax),
                'X-RateLimit-Remaining': '0',
              },
              authCors
            );
            return;
          }
        }

        if (!authService) {
          sendJsonForReq(
            req,
            res,
            501,
            {
              error: 'AUTH_NOT_CONFIGURED',
              message:
                'Admin authentication is disabled: DB-backed authentication (DATABASE_URL) is not configured server-side.',
            },
            {},
            authCors
          );
          return;
        }

        try {
          const clientIp = resolveClientIp(req, trustedProxyIps);
          if (isLoginRoute) {
            const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
            if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
              sendJsonForReq(
                req,
                res,
                415,
                { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' },
                {},
                authCors
              );
              return;
            }
            const rawBody = await readJsonBody(req, MAX_AUTH_BODY_BYTES);
            const validated = validateLoginPayload(rawBody);
            if (!validated.ok) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_REQUEST', message: validated.message },
                {},
                authCors
              );
              return;
            }
            const session = await authService.login({
              email: validated.value.email,
              password: validated.value.password,
              clientIp,
              userAgent: req.headers?.['user-agent'] ?? null,
            });
            sendJsonForReq(req, res, 200, session, {}, authCors);
            return;
          }

          const token = extractBearerToken(req);
          const authenticated = await authService.authenticateSession(token);

          if (isMeRoute) {
            sendJsonForReq(
              req,
              res,
              200,
              {
                user: authenticated.user,
                session: { id: authenticated.sessionId, expiresAt: authenticated.expiresAt },
              },
              {},
              authCors
            );
            return;
          }

          if (isLogoutRoute) {
            const result = await authService.logout({
              token,
              actor: authenticated.user,
              clientIp,
            });
            sendJsonForReq(req, res, 200, result, {}, authCors);
            return;
          }

          // POST /api/auth/admin/revoke-sessions
          const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
          if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
            sendJsonForReq(
              req,
              res,
              415,
              { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' },
              {},
              authCors
            );
            return;
          }
          const rawBody = await readJsonBody(req, MAX_AUTH_BODY_BYTES);
          const validated = validateRevokePayload(rawBody);
          if (!validated.ok) {
            sendJsonForReq(
              req,
              res,
              400,
              { error: 'INVALID_REQUEST', message: validated.message },
              {},
              authCors
            );
            return;
          }
          const revoked = await authService.revokeUserSessions({
            targetUserId: validated.value.userId ?? authenticated.user.id,
            actor: authenticated.user,
            clientIp,
          });
          sendJsonForReq(req, res, 200, revoked, {}, authCors);
          return;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJsonForReq(req, res, 413, { error: 'PAYLOAD_TOO_LARGE', message: err.message }, {}, authCors);
            return;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJsonForReq(req, res, 400, { error: 'INVALID_JSON', message: err.message }, {}, authCors);
            return;
          }
          if (err instanceof AuthError) {
            const extra = {};
            if (err.status === 401) extra['WWW-Authenticate'] = 'Bearer';
            if (err.retryAfterSeconds) extra['Retry-After'] = String(err.retryAfterSeconds);
            sendJsonForReq(
              req,
              res,
              err.status,
              { error: err.code, message: err.message },
              extra,
              authCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            {
              error: 'INTERNAL_SERVER_ERROR',
              message: 'Authentication request failed.',
              timestamp: new Date().toISOString(),
            },
            {},
            authCors
          );
          return;
        }
      }

      // Manual metadata review API (RBAC + DB-backed session auth; zero static token fallback).
      if (isReviewRoute) {
        const isDecisionRoute = pathname === '/api/review/tmdb/decision';
        const isPendingRoute = pathname === '/api/review/tmdb/pending';
        const isCanonicalRoute = pathname === '/api/review/tmdb/canonical-movies';
        const isHistoryRoute = pathname === '/api/review/tmdb/history';
        const isAuditLogsRoute = pathname === '/api/review/tmdb/audit-logs';
        const reviewCors = {
          methods: isDecisionRoute ? 'POST, OPTIONS' : 'GET, OPTIONS',
          headers: 'Content-Type, Accept, Authorization',
        };
        const reviewRate = consumeReviewRateLimit(req);
        if (!reviewRate.allowed) {
          sendJsonForReq(
            req,
            res,
            429,
            {
              error: 'RATE_LIMITED',
              message: 'Too many review API requests. Please retry after the indicated delay.',
            },
            {
              'Retry-After': String(reviewRate.retryAfterSeconds),
              'X-RateLimit-Limit': String(reviewRateLimitMax),
              'X-RateLimit-Remaining': '0',
            },
            reviewCors
          );
          return;
        }

        if (
          !isDecisionRoute &&
          !isPendingRoute &&
          !isCanonicalRoute &&
          !isHistoryRoute &&
          !isAuditLogsRoute
        ) {
          sendJsonForReq(
            req,
            res,
            404,
            { error: 'NOT_FOUND', path: pathname, message: 'Unknown review API endpoint.' },
            {},
            reviewCors
          );
          return;
        }

        if (isDecisionRoute && req.method !== 'POST') {
          sendJsonForReq(
            req,
            res,
            405,
            { error: 'METHOD_NOT_ALLOWED', message: 'Review decision endpoint supports POST only.' },
            { Allow: 'POST, OPTIONS' },
            reviewCors
          );
          return;
        }

        if (!isDecisionRoute && req.method !== 'GET') {
          sendJsonForReq(
            req,
            res,
            405,
            { error: 'METHOD_NOT_ALLOWED', message: 'Read-only review endpoint supports GET only.' },
            { Allow: 'GET, OPTIONS' },
            reviewCors
          );
          return;
        }

        if (!authService) {
          sendJsonForReq(
            req,
            res,
            501,
            {
              error: 'AUTH_NOT_CONFIGURED',
              message:
                'Manual review API is disabled: DB-backed admin authentication is not configured. Static CINECOMPARE_REVIEW_ADMIN_TOKEN is deprecated.',
            },
            {},
            reviewCors
          );
          return;
        }

        let authenticated;
        try {
          const providedToken = extractBearerToken(req);
          authenticated = await authService.authenticateSession(providedToken);
        } catch (err) {
          if (err instanceof AuthError) {
            sendJsonForReq(
              req,
              res,
              err.status,
              { error: err.code, message: err.message },
              { 'WWW-Authenticate': 'Bearer' },
              reviewCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            {
              error: 'INTERNAL_SERVER_ERROR',
              message: 'Authentication verification failed.',
              timestamp: new Date().toISOString(),
            },
            {},
            reviewCors
          );
          return;
        }

        const requiredPermission = isAuditLogsRoute
          ? 'audit:read'
          : isDecisionRoute
            ? 'review:decide'
            : 'review:read';
        if (!hasPermission(authenticated.user.role, requiredPermission)) {
          sendJsonForReq(
            req,
            res,
            403,
            {
              error: 'FORBIDDEN',
              message: 'Insufficient role permission for this review operation.',
            },
            {},
            reviewCors
          );
          return;
        }

        if (isAuditLogsRoute) {
          if (!auditLogService) {
            sendJsonForReq(
              req,
              res,
              501,
              {
                error: 'AUDIT_LOG_NOT_CONFIGURED',
                message: 'DATABASE_URL is not configured for audit log access.',
              },
              {},
              reviewCors
            );
            return;
          }
        } else if (!matchingService) {
          sendJsonForReq(
            req,
            res,
            501,
            {
              error: 'REVIEW_DATABASE_NOT_CONFIGURED',
              message: 'DATABASE_URL is not configured for manual movie match reviews.',
            },
            {},
            reviewCors
          );
          return;
        }

        try {
          if (isAuditLogsRoute) {
            const limitRes = parseBoundedLimit(q.get('limit'), 50, 200);
            if (!limitRes.ok) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 200.' },
                {},
                reviewCors
              );
              return;
            }
            const actionFilter = q.get('action') || null;
            if (actionFilter && !ALLOWED_AUDIT_ACTIONS.has(actionFilter)) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_ACTION', message: 'Unsupported audit action filter.' },
                {},
                reviewCors
              );
              return;
            }
            const actorEmailFilter = q.get('actorEmail') || null;
            const items = await auditLogService.listAuditLogs({
              action: actionFilter,
              actorEmail: actorEmailFilter,
              limit: limitRes.value,
            });
            sendJsonForReq(req, res, 200, { items, isDemo: false }, {}, reviewCors);
            return;
          }

          if (isPendingRoute) {
            const limitRes = parseBoundedLimit(q.get('limit'), 50, 100);
            if (!limitRes.ok) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 100.' },
                {},
                reviewCors
              );
              return;
            }
            const items = await matchingService.listPending({ limit: limitRes.value });
            sendJsonForReq(
              req,
              res,
              200,
              {
                items,
                targetTable: 'provider_movie_match_reviews',
                requiresManualReview: true,
                isDemo: false,
              },
              {},
              reviewCors
            );
            return;
          }

          if (isCanonicalRoute) {
            const limitRes = parseBoundedLimit(q.get('limit'), 25, 50);
            if (!limitRes.ok) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 50.' },
                {},
                reviewCors
              );
              return;
            }
            const queryText = (q.get('q') ?? '').trim();
            if (queryText.length > 100) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_QUERY', message: 'q must be at most 100 characters.' },
                {},
                reviewCors
              );
              return;
            }
            const items = await matchingService.listCanonicalProviderMovies({
              query: queryText,
              limit: limitRes.value,
            });
            sendJsonForReq(
              req,
              res,
              200,
              {
                items,
                dataSource: 'provider',
                isDemo: false,
              },
              {},
              reviewCors
            );
            return;
          }

          if (isHistoryRoute) {
            const limitRes = parseBoundedLimit(q.get('limit'), 50, 100);
            if (!limitRes.ok) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 100.' },
                {},
                reviewCors
              );
              return;
            }
            const status = q.get('status') || 'all';
            if (!['all', 'approved', 'rejected'].includes(status)) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_STATUS', message: 'status must be all, approved, or rejected.' },
                {},
                reviewCors
              );
              return;
            }
            const items = await matchingService.listReviews({ status, limit: limitRes.value });
            sendJsonForReq(
              req,
              res,
              200,
              {
                items,
                status,
                targetTable: 'provider_movie_match_reviews',
                isDemo: false,
              },
              {},
              reviewCors
            );
            return;
          }

          // POST /api/review/tmdb/decision
          const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
          if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
            sendJsonForReq(
              req,
              res,
              415,
              {
                error: 'UNSUPPORTED_MEDIA_TYPE',
                message: 'Content-Type must be application/json.',
              },
              {},
              reviewCors
            );
            return;
          }

          const rawBody = await readJsonBody(req, MAX_REVIEW_BODY_BYTES);
          const validated = validateDecisionPayload(rawBody);
          if (!validated.ok) {
            sendJsonForReq(
              req,
              res,
              400,
              { error: 'INVALID_REQUEST', message: validated.message },
              {},
              reviewCors
            );
            return;
          }

          const clientIp = resolveClientIp(req, trustedProxyIps);
          const saved = await matchingService.reviewMovie({
            ...validated.value,
            reviewedByUserId: authenticated.user.id,
            actor: authenticated.user,
            auditLog: auditLogService,
            requestIpHash: hashClientIp(clientIp, ipHashSalt),
          });
          sendJsonForReq(
            req,
            res,
            200,
            {
              review: saved,
              targetTable: 'provider_movie_match_reviews',
              mutatesCanonicalMovies: false,
              isDemo: false,
            },
            {},
            reviewCors
          );
          return;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJsonForReq(req, res, 413, { error: 'PAYLOAD_TOO_LARGE', message: err.message }, {}, reviewCors);
            return;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJsonForReq(req, res, 400, { error: 'INVALID_JSON', message: err.message }, {}, reviewCors);
            return;
          }
          if (err?.message === 'Provider movie metadata was not found.') {
            sendJsonForReq(
              req,
              res,
              404,
              { error: 'METADATA_NOT_FOUND', message: 'Provider movie metadata was not found.' },
              {},
              reviewCors
            );
            return;
          }
          if (err?.message === 'Canonical target must be an existing provider-sourced movie.') {
            sendJsonForReq(
              req,
              res,
              422,
              {
                error: 'INVALID_CANONICAL_TARGET',
                message: 'Canonical target must be an existing provider-sourced movie.',
              },
              {},
              reviewCors
            );
            return;
          }
          if (err instanceof TypeError || err instanceof RangeError) {
            sendJsonForReq(
              req,
              res,
              400,
              {
                error: 'INVALID_REQUEST',
                message: sanitizeErrorMessage(err.message),
              },
              {},
              reviewCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            {
              error: 'INTERNAL_SERVER_ERROR',
              message: 'Review request failed.',
              timestamp: new Date().toISOString(),
            },
            {},
            reviewCors
          );
          return;
        }
      }

      // Admin-only Authorized Partner Integration Registry & Config APIs
      // (strict DB-backed session auth, RBAC, zero secrets stored or returned).
      if (isPartnerIntegrationRoute) {
        const integrationCors = {
          methods: 'GET, POST, OPTIONS',
          headers: 'Content-Type, Accept, Authorization',
        };
        const intRate = consumeReviewRateLimit(req);
        if (!intRate.allowed) {
          sendJsonForReq(
            req,
            res,
            429,
            {
              error: 'RATE_LIMITED',
              message: 'Too many partner integration requests. Please retry after the indicated delay.',
            },
            {
              'Retry-After': String(intRate.retryAfterSeconds),
              'X-RateLimit-Limit': String(reviewRateLimitMax),
              'X-RateLimit-Remaining': '0',
            },
            integrationCors
          );
          return;
        }

        if (!authService || !partnerIntegrationService) {
          sendJsonForReq(
            req,
            res,
            501,
            {
              error: 'PARTNER_INTEGRATION_API_NOT_CONFIGURED',
              message:
                'Partner integration API is disabled: DB-backed authentication (DATABASE_URL) is not configured server-side.',
            },
            {},
            integrationCors
          );
          return;
        }

        let authenticated;
        try {
          const providedToken = extractBearerToken(req);
          authenticated = await authService.authenticateSession(providedToken);
        } catch (err) {
          if (err instanceof AuthError) {
            sendJsonForReq(
              req,
              res,
              err.status,
              { error: err.code, message: err.message },
              { 'WWW-Authenticate': 'Bearer' },
              integrationCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            { error: 'INTERNAL_SERVER_ERROR', message: 'Authentication verification failed.' },
            {},
            integrationCors
          );
          return;
        }

        const safeDecodeParam = (raw) => {
          try {
            return decodeURIComponent(raw);
          } catch {
            return null;
          }
        };

        const requireJsonBody = async () => {
          const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
          if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
            sendJsonForReq(
              req,
              res,
              415,
              { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' },
              {},
              integrationCors
            );
            return null;
          }
          return readJsonBody(req, MAX_PARTNER_BODY_BYTES);
        };

        const denyForbidden = (msg) => {
          sendJsonForReq(req, res, 403, { error: 'FORBIDDEN', message: msg }, {}, integrationCors);
        };

        const clientIp = resolveClientIp(req, trustedProxyIps);
        const requestIpHash = hashClientIp(clientIp, ipHashSalt);

        try {
          if (pathname === '/api/admin/partner-integrations') {
            if (req.method === 'GET') {
              if (!hasPermission(authenticated.user.role, 'partner_integrations:read')) {
                denyForbidden('Admin role is required to view partner integrations.');
                return;
              }
              const limitRes = parseBoundedLimit(q.get('limit'), 50, 100);
              if (!limitRes.ok) {
                sendJsonForReq(
                  req,
                  res,
                  400,
                  { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 100.' },
                  {},
                  integrationCors
                );
                return;
              }
              const items = await partnerIntegrationService.listIntegrations({
                status: q.get('status') || null,
                limit: limitRes.value,
              });
              sendJsonForReq(
                req,
                res,
                200,
                { items, dataSource: 'provider', isDemo: false },
                {},
                integrationCors
              );
              return;
            }
            if (req.method === 'POST') {
              if (!hasPermission(authenticated.user.role, 'partner_integrations:manage')) {
                denyForbidden('Admin role is required to create partner integrations.');
                return;
              }
              const body = await requireJsonBody();
              if (!body) return;
              const integration = await partnerIntegrationService.createIntegration({
                payload: body,
                actor: authenticated.user,
                requestIpHash,
              });
              sendJsonForReq(
                req,
                res,
                201,
                { integration, requiresManualReview: true, dataSource: 'provider', isDemo: false },
                {},
                integrationCors
              );
              return;
            }
            sendJsonForReq(
              req,
              res,
              405,
              { error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
              { Allow: 'GET, POST, OPTIONS' },
              integrationCors
            );
            return;
          }

          const validateMatch = pathname.match(
            /^\/api\/admin\/partner-integrations\/([^/]+)\/validate$/
          );
          if (validateMatch) {
            if (req.method !== 'POST') {
              sendJsonForReq(
                req,
                res,
                405,
                { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' },
                { Allow: 'POST, OPTIONS' },
                integrationCors
              );
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner_integrations:manage')) {
              denyForbidden('Admin role is required to validate partner integrations.');
              return;
            }
            const integrationId = safeDecodeParam(validateMatch[1]);
            if (integrationId === null) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_REQUEST', message: 'Malformed integration ID encoding.' },
                {},
                integrationCors
              );
              return;
            }
            const result = await partnerIntegrationService.validateIntegrationConnection({
              integrationId,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(req, res, 200, result, {}, integrationCors);
            return;
          }

          const disableMatch = pathname.match(
            /^\/api\/admin\/partner-integrations\/([^/]+)\/disable$/
          );
          if (disableMatch) {
            if (req.method !== 'POST') {
              sendJsonForReq(
                req,
                res,
                405,
                { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' },
                { Allow: 'POST, OPTIONS' },
                integrationCors
              );
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner_integrations:manage')) {
              denyForbidden('Admin role is required to disable partner integrations.');
              return;
            }
            const integrationId = safeDecodeParam(disableMatch[1]);
            if (integrationId === null) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_REQUEST', message: 'Malformed integration ID encoding.' },
                {},
                integrationCors
              );
              return;
            }
            let reason = null;
            const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
            if (contentType) {
              const body = await requireJsonBody();
              if (!body) return;
              reason = body.reason ?? null;
            }
            const integration = await partnerIntegrationService.disableIntegration({
              integrationId,
              reason,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(
              req,
              res,
              200,
              { integration, dataSource: 'provider', isDemo: false },
              {},
              integrationCors
            );
            return;
          }

          const itemMatch = pathname.match(/^\/api\/admin\/partner-integrations\/([^/]+)$/);
          if (itemMatch) {
            const integrationId = safeDecodeParam(itemMatch[1]);
            if (integrationId === null) {
              sendJsonForReq(
                req,
                res,
                400,
                { error: 'INVALID_REQUEST', message: 'Malformed integration ID encoding.' },
                {},
                integrationCors
              );
              return;
            }
            if (req.method === 'GET') {
              if (!hasPermission(authenticated.user.role, 'partner_integrations:read')) {
                denyForbidden('Admin role is required to view partner integrations.');
                return;
              }
              const integration = await partnerIntegrationService.getIntegrationById({
                integrationId,
              });
              sendJsonForReq(
                req,
                res,
                200,
                { integration, dataSource: 'provider', isDemo: false },
                {},
                integrationCors
              );
              return;
            }
            if (req.method === 'POST') {
              if (!hasPermission(authenticated.user.role, 'partner_integrations:manage')) {
                denyForbidden('Admin role is required to update partner integrations.');
                return;
              }
              const body = await requireJsonBody();
              if (!body) return;
              const integration = await partnerIntegrationService.updateIntegration({
                integrationId,
                payload: body,
                actor: authenticated.user,
                requestIpHash,
              });
              sendJsonForReq(
                req,
                res,
                200,
                { integration, requiresManualReview: true, dataSource: 'provider', isDemo: false },
                {},
                integrationCors
              );
              return;
            }
            sendJsonForReq(
              req,
              res,
              405,
              { error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
              { Allow: 'GET, POST, OPTIONS' },
              integrationCors
            );
            return;
          }

          sendJsonForReq(
            req,
            res,
            404,
            { error: 'NOT_FOUND', path: pathname, message: 'Unknown partner integration endpoint.' },
            {},
            integrationCors
          );
          return;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJsonForReq(req, res, 413, { error: 'PAYLOAD_TOO_LARGE', message: err.message }, {}, integrationCors);
            return;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJsonForReq(req, res, 400, { error: 'INVALID_JSON', message: err.message }, {}, integrationCors);
            return;
          }
          if (err instanceof PartnerIntegrationError) {
            sendJsonForReq(
              req,
              res,
              err.status,
              { error: err.code, message: err.message },
              {},
              integrationCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            {
              error: 'INTERNAL_SERVER_ERROR',
              message: 'Partner integration request failed.',
              timestamp: new Date().toISOString(),
            },
            {},
            integrationCors
          );
          return;
        }
      }

      // Cinema Partner Dashboard & Admin Partner Review APIs (DB-backed session auth + strict RBAC).
      if (isPartnerRoute || isAdminPartnerRoute) {
        const partnerCors = {
          methods: 'GET, POST, OPTIONS',
          headers: 'Content-Type, Accept, Authorization',
        };
        const reviewRate = consumeReviewRateLimit(req);
        if (!reviewRate.allowed) {
          sendJsonForReq(
            req,
            res,
            429,
            {
              error: 'RATE_LIMITED',
              message: 'Too many partner API requests. Please retry after the indicated delay.',
            },
            {
              'Retry-After': String(reviewRate.retryAfterSeconds),
              'X-RateLimit-Limit': String(reviewRateLimitMax),
              'X-RateLimit-Remaining': '0',
            },
            partnerCors
          );
          return;
        }

        if (!authService || !partnerService) {
          sendJsonForReq(
            req,
            res,
            501,
            {
              error: 'PARTNER_API_NOT_CONFIGURED',
              message:
                'Cinema partner API is disabled: DB-backed authentication (DATABASE_URL) is not configured server-side.',
            },
            {},
            partnerCors
          );
          return;
        }

        let authenticated;
        try {
          const providedToken = extractBearerToken(req);
          authenticated = await authService.authenticateSession(providedToken);
        } catch (err) {
          if (err instanceof AuthError) {
            sendJsonForReq(
              req,
              res,
              err.status,
              { error: err.code, message: err.message },
              { 'WWW-Authenticate': 'Bearer' },
              partnerCors
            );
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            { error: 'INTERNAL_SERVER_ERROR', message: 'Authentication verification failed.' },
            {},
            partnerCors
          );
          return;
        }

        const requireJsonBody = async () => {
          const contentType = String(req.headers?.['content-type'] ?? '').trim().toLowerCase();
          if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
            sendJsonForReq(
              req,
              res,
              415,
              { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' },
              {},
              partnerCors
            );
            return null;
          }
          return readJsonBody(req, MAX_PARTNER_BODY_BYTES);
        };

        const denyForbidden = (msg) => {
          sendJsonForReq(req, res, 403, { error: 'FORBIDDEN', message: msg }, {}, partnerCors);
        };

        const clientIp = resolveClientIp(req, trustedProxyIps);
        const requestIpHash = hashClientIp(clientIp, ipHashSalt);

        try {
          if (isPartnerRoute) {
            if (pathname === '/api/partner/cinemas') {
              if (req.method !== 'GET') {
                sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET.' }, { Allow: 'GET, OPTIONS' }, partnerCors);
                return;
              }
              if (!hasPermission(authenticated.user.role, 'partner:read_own')) {
                denyForbidden('Only cinema_partner accounts can access partner cinema lists.');
                return;
              }
              const items = await partnerService.listAssignedCinemas({ user: authenticated.user });
              sendJsonForReq(req, res, 200, { items, sourceType: 'partner', isDemo: false }, {}, partnerCors);
              return;
            }

            const workspaceMatch = pathname.match(/^\/api\/partner\/cinemas\/([^/]+)\/workspace$/);
            if (workspaceMatch) {
              if (req.method !== 'GET') {
                sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET.' }, { Allow: 'GET, OPTIONS' }, partnerCors);
                return;
              }
              if (!hasPermission(authenticated.user.role, 'partner:read_own')) {
                denyForbidden('Only cinema_partner accounts can access cinema workspaces.');
                return;
              }
              const cinemaId = decodeURIComponent(workspaceMatch[1]);
              const workspace = await partnerService.getAssignedCinemaWorkspace({
                user: authenticated.user,
                cinemaId,
              });
              sendJsonForReq(req, res, 200, workspace, {}, partnerCors);
              return;
            }

            const submitMatch = pathname.match(/^\/api\/partner\/cinemas\/([^/]+)\/submissions$/);
            if (submitMatch) {
              if (req.method !== 'POST') {
                sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
                return;
              }
              if (!hasPermission(authenticated.user.role, 'partner:submit_own')) {
                denyForbidden('Only cinema_partner accounts can submit cinema updates.');
                return;
              }
              const body = await requireJsonBody();
              if (!body) return;
              const cinemaId = decodeURIComponent(submitMatch[1]);
              const submission = await partnerService.createSubmission({
                user: authenticated.user,
                cinemaId,
                submissionType: body.submissionType,
                targetSlotKey: body.targetSlotKey ?? null,
                payload: body.payload,
                partnerNote: body.partnerNote ?? null,
                requestIpHash,
              });
              sendJsonForReq(
                req,
                res,
                201,
                { submission, requiresAdminApproval: true, sourceType: 'partner', isDemo: false },
                {},
                partnerCors
              );
              return;
            }

            const updateSubMatch = pathname.match(/^\/api\/partner\/submissions\/([^/]+)$/);
            if (updateSubMatch) {
              if (req.method !== 'POST') {
                sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
                return;
              }
              if (!hasPermission(authenticated.user.role, 'partner:submit_own')) {
                denyForbidden('Only cinema_partner accounts can edit pending submissions.');
                return;
              }
              const body = await requireJsonBody();
              if (!body) return;
              const submissionId = decodeURIComponent(updateSubMatch[1]);
              const submission = await partnerService.updatePendingSubmission({
                user: authenticated.user,
                submissionId,
                payload: body.payload,
                partnerNote: body.partnerNote ?? null,
                requestIpHash,
              });
              sendJsonForReq(
                req,
                res,
                200,
                { submission, requiresAdminApproval: true, sourceType: 'partner', isDemo: false },
                {},
                partnerCors
              );
              return;
            }

            sendJsonForReq(req, res, 404, { error: 'NOT_FOUND', path: pathname, message: 'Unknown partner endpoint.' }, {}, partnerCors);
            return;
          }

          // Admin / Reviewer partner management routes
          if (pathname === '/api/admin/partners/users') {
            if (!hasPermission(authenticated.user.role, 'partner:manage')) {
              denyForbidden('Admin role is required to manage partner accounts.');
              return;
            }
            if (req.method === 'GET') {
              const items = await partnerService.listPartnerAccounts();
              sendJsonForReq(req, res, 200, { items, isDemo: false }, {}, partnerCors);
              return;
            }
            if (req.method === 'POST') {
              const body = await requireJsonBody();
              if (!body) return;
              const user = await partnerService.createPartnerAccount({
                email: body.email,
                displayName: body.displayName,
                password: body.password,
                cinemaIds: body.cinemaIds ?? [],
                actor: authenticated.user,
                requestIpHash,
              });
              sendJsonForReq(req, res, 201, { user, isDemo: false }, {}, partnerCors);
              return;
            }
            sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' }, { Allow: 'GET, POST, OPTIONS' }, partnerCors);
            return;
          }

          const statusMatch = pathname.match(/^\/api\/admin\/partners\/users\/([^/]+)\/status$/);
          if (statusMatch) {
            if (req.method !== 'POST') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner:manage')) {
              denyForbidden('Admin role is required to activate or deactivate partner accounts.');
              return;
            }
            const body = await requireJsonBody();
            if (!body) return;
            const userId = decodeURIComponent(statusMatch[1]);
            const result = await partnerService.updatePartnerAccountStatus({
              userId,
              isActive: body.isActive,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(req, res, 200, result, {}, partnerCors);
            return;
          }

          if (pathname === '/api/admin/partners/cinemas') {
            if (req.method !== 'GET') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET.' }, { Allow: 'GET, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner:manage')) {
              denyForbidden('Admin role is required to list provider cinemas for assignment.');
              return;
            }
            const items = await partnerService.listProviderCinemas();
            sendJsonForReq(req, res, 200, { items, dataSource: 'provider', isDemo: false }, {}, partnerCors);
            return;
          }

          if (pathname === '/api/admin/partners/assignments') {
            if (req.method !== 'POST') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner:manage')) {
              denyForbidden('Admin role is required to assign cinemas to partners.');
              return;
            }
            const body = await requireJsonBody();
            if (!body) return;
            const assignment = await partnerService.assignCinemaToPartner({
              userId: body.userId,
              cinemaId: body.cinemaId,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(req, res, 200, { assignment, isDemo: false }, {}, partnerCors);
            return;
          }

          if (pathname === '/api/admin/partners/assignments/remove') {
            if (req.method !== 'POST') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner:manage')) {
              denyForbidden('Admin role is required to remove cinema assignments.');
              return;
            }
            const body = await requireJsonBody();
            if (!body) return;
            const result = await partnerService.unassignCinemaFromPartner({
              userId: body.userId,
              cinemaId: body.cinemaId,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(req, res, 200, result, {}, partnerCors);
            return;
          }

          if (pathname === '/api/admin/partners/submissions') {
            if (req.method !== 'GET') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use GET.' }, { Allow: 'GET, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner_review:read')) {
              denyForbidden('Reviewer, viewer, or admin role is required to inspect partner submissions.');
              return;
            }
            const limitRes = parseBoundedLimit(q.get('limit'), 50, 100);
            if (!limitRes.ok) {
              sendJsonForReq(req, res, 400, { error: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 100.' }, {}, partnerCors);
              return;
            }
            const status = q.get('status') || 'pending';
            const items = await partnerService.listSubmissionsForReview({ status, limit: limitRes.value });
            sendJsonForReq(req, res, 200, { items, status, sourceType: 'partner', isDemo: false }, {}, partnerCors);
            return;
          }

          const decisionMatch = pathname.match(/^\/api\/admin\/partners\/submissions\/([^/]+)\/decision$/);
          if (decisionMatch) {
            if (req.method !== 'POST') {
              sendJsonForReq(req, res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' }, { Allow: 'POST, OPTIONS' }, partnerCors);
              return;
            }
            if (!hasPermission(authenticated.user.role, 'partner_review:decide')) {
              denyForbidden('Reviewer or admin role is required to approve or reject submissions.');
              return;
            }
            const body = await requireJsonBody();
            if (!body) return;
            const submissionId = decodeURIComponent(decisionMatch[1]);
            const submission = await partnerService.reviewSubmission({
              submissionId,
              decision: body.decision,
              reviewNote: body.reviewNote ?? null,
              actor: authenticated.user,
              requestIpHash,
            });
            sendJsonForReq(req, res, 200, { submission, sourceType: 'partner', isDemo: false }, {}, partnerCors);
            return;
          }

          sendJsonForReq(req, res, 404, { error: 'NOT_FOUND', path: pathname, message: 'Unknown admin partner endpoint.' }, {}, partnerCors);
          return;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJsonForReq(req, res, 413, { error: 'PAYLOAD_TOO_LARGE', message: err.message }, {}, partnerCors);
            return;
          }
          if (err instanceof InvalidJsonBodyError) {
            sendJsonForReq(req, res, 400, { error: 'INVALID_JSON', message: err.message }, {}, partnerCors);
            return;
          }
          if (err instanceof PartnerError) {
            sendJsonForReq(req, res, err.status, { error: err.code, message: err.message }, {}, partnerCors);
            return;
          }
          sendJsonForReq(
            req,
            res,
            500,
            {
              error: 'INTERNAL_SERVER_ERROR',
              message: 'Partner request failed.',
              timestamp: new Date().toISOString(),
            },
            {},
            partnerCors
          );
          return;
        }
      }

      if (req.method !== 'GET') {
        sendJson(res, 405, {
          error: 'METHOD_NOT_ALLOWED',
          message: 'Read-only proxy skeleton supports GET requests only.',
        });
        return;
      }

      if (pathname === '/api/health') {
        const dbConfigured = Boolean(repository);
        let freshness = null;
        if (repository && typeof repository.getFreshnessSummary === 'function') {
          try {
            freshness = await repository.getFreshnessSummary();
          } catch {
            freshness = null;
          }
        }
        sendJson(res, 200, {
          status: dbInitError ? 'degraded' : 'ok',
          service: 'cinecompare-proxy-skeleton',
          mode: dbConfigured
            ? `postgres-${dbScope}`
            : PROVIDER_NAME
              ? 'configured'
              : 'unconfigured-proxy-skeleton',
          providerConfigured: Boolean(PROVIDER_NAME),
          databaseConfigured: dbConfigured,
          dataScope: dbScope,
          // Avoid exposing infrastructure hostnames or raw initialization errors publicly.
          databaseError: dbInitError ? 'Database initialization failed.' : null,
          freshness,
          tmdbPreviewConfigured: Boolean(tmdbConnector?.isConfigured?.()?.configured),
          authConfigured: Boolean(authService),
          reviewApiConfigured: Boolean(authService && matchingService),
          partnerApiConfigured: Boolean(authService && partnerService),
          staticReviewTokenDeprecated: true,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Optional server-only TMDB metadata preview route (no PostgreSQL required).
      // Strictly metadata only — never returns showtimes, ticket prices, or seat data,
      // never falls back to demo data, and never presents a failed refresh as fresh data.
      if (pathname === '/api/preview/tmdb/movies') {
        const cfg = tmdbConnector.isConfigured();
        if (!cfg.configured) {
          sendJson(res, 501, {
            error: cfg.code,
            message: cfg.message,
            isDemo: false,
            isStale: true,
            fetchedAt: null,
            timestamp: new Date(nowFn()).toISOString(),
          });
          return;
        }

        const nowMs = nowFn();
        const isCacheFresh =
          tmdbPreviewCache !== null && nowMs - tmdbPreviewCache.fetchedAtMs < tmdbCacheTtlMs;

        if (isCacheFresh) {
          const catalog = tmdbPreviewCache.catalog;
          sendJson(res, 200, {
            ...catalog,
            sourceMeta: {
              isDemo: false,
              providerName: catalog.providerName,
              fetchedAt: catalog.fetchedAt,
              isStale: false,
              attributionText: catalog.attributionText,
              attributionUrl: catalog.attributionUrl,
              pricingCompleteness: 'none',
            },
            cache: {
              hit: true,
              ttlMs: tmdbCacheTtlMs,
              isStale: false,
            },
          });
          return;
        }

        try {
          const catalog = await tmdbConnector.fetchMovieCatalog();
          const fetchedAt = catalog.fetchedAt ?? new Date(nowFn()).toISOString();
          tmdbPreviewCache = {
            catalog: { ...catalog, fetchedAt },
            fetchedAtMs: nowFn(),
          };
          sendJson(res, 200, {
            ...tmdbPreviewCache.catalog,
            sourceMeta: {
              isDemo: false,
              providerName: catalog.providerName,
              fetchedAt,
              isStale: false,
              attributionText: catalog.attributionText,
              attributionUrl: catalog.attributionUrl,
              pricingCompleteness: 'none',
            },
            cache: {
              hit: false,
              ttlMs: tmdbCacheTtlMs,
              isStale: false,
            },
          });
          return;
        } catch (err) {
          if (err instanceof TmdbConfigError) {
            sendJson(res, 501, {
              error: err.code,
              message: sanitizeErrorMessage(err.message),
              isDemo: false,
              isStale: true,
              fetchedAt: tmdbPreviewCache?.catalog?.fetchedAt ?? null,
              timestamp: new Date(nowFn()).toISOString(),
            });
            return;
          }
          const isTimeout = err instanceof TmdbRequestError && err.code === 'ETIMEDOUT';
          const isRateLimit = err instanceof TmdbRequestError && err.status === 429;
          const isUnauthorized = err instanceof TmdbRequestError && err.code === 'UNAUTHORIZED';
          const httpStatus = isTimeout
            ? 504
            : isRateLimit
              ? 429
              : isUnauthorized
                ? 502
                : 503;

          // Never return a failed refresh as a fresh HTTP 200 success payload.
          sendJson(res, httpStatus, {
            error: err instanceof TmdbRequestError ? err.code : 'TMDB_PREVIEW_UNAVAILABLE',
            message: sanitizeErrorMessage(err?.message ?? 'TMDB preview request failed.'),
            isDemo: false,
            isStale: true,
            fetchedAt: tmdbPreviewCache?.catalog?.fetchedAt ?? null,
            timestamp: new Date(nowFn()).toISOString(),
          });
          return;
        }
      }

      const supportedRoutes = [
        /^\/api\/cities$/,
        /^\/api\/dates$/,
        /^\/api\/movies$/,
        /^\/api\/movies\/[^/]+$/,
        /^\/api\/cinemas$/,
        /^\/api\/cinemas\/[^/]+$/,
        /^\/api\/cinemas\/[^/]+\/showtimes$/,
        /^\/api\/showtimes$/,
        /^\/api\/city-showtimes$/,
        /^\/api\/deals$/,
        /^\/api\/search$/,
      ];

      if (!supportedRoutes.some((pattern) => pattern.test(pathname))) {
        sendJson(res, 404, {
          error: 'NOT_FOUND',
          path: pathname,
          message: 'Unknown CineCompare proxy endpoint.',
        });
        return;
      }

      // Default unconfigured mode: return honest 501 (never fabricate live data or fallback to demo)
      if (!repository) {
        sendJson(res, 501, unconfiguredPayload(pathname, q));
        return;
      }

      // Optional DB-backed mode (strictly scoped by CINECOMPARE_DB_DATA_SCOPE)
      if (pathname === '/api/cities') {
        sendJson(res, 200, await repository.getCities());
        return;
      }
      if (pathname === '/api/dates') {
        sendJson(res, 200, await repository.getDates());
        return;
      }
      if (pathname === '/api/movies') {
        const cityId = q.get('cityId') || undefined;
        const dateKey = q.get('dateKey') || undefined;
        if (dateKey && !isValidIsoDate(dateKey)) {
          sendJson(res, 400, { error: 'INVALID_DATE_KEY', message: 'Expected YYYY-MM-DD dateKey.' });
          return;
        }
        sendJson(res, 200, await repository.getMovies({ cityId, dateKey }));
        return;
      }
      const movieMatch = pathname.match(/^\/api\/movies\/([^/]+)$/);
      if (movieMatch) {
        const slug = decodeURIComponent(movieMatch[1]);
        const cityId = q.get('cityId') || undefined;
        const dateKey = q.get('dateKey') || undefined;
        const movie = await repository.getMovieBySlug(slug, { cityId, dateKey });
        if (!movie) {
          sendJson(res, 404, { error: 'MOVIE_NOT_FOUND', slug });
          return;
        }
        sendJson(res, 200, movie);
        return;
      }
      if (pathname === '/api/cinemas') {
        const cityId = q.get('cityId') || '';
        if (!cityId) {
          sendJson(res, 400, { error: 'MISSING_CITY_ID', message: 'cityId query parameter is required.' });
          return;
        }
        sendJson(
          res,
          200,
          await repository.getCinemasByCity({
            cityId,
            locality: q.get('locality') || undefined,
            coordinates: parseCoords(q),
            originLabel: q.get('originLabel') || undefined,
          })
        );
        return;
      }
      const cinemaShowtimesMatch = pathname.match(/^\/api\/cinemas\/([^/]+)\/showtimes$/);
      if (cinemaShowtimesMatch) {
        const cinemaId = decodeURIComponent(cinemaShowtimesMatch[1]);
        const dateKey = q.get('dateKey') || '';
        if (!isValidIsoDate(dateKey)) {
          sendJson(res, 400, { error: 'INVALID_DATE_KEY', message: 'Expected YYYY-MM-DD dateKey.' });
          return;
        }
        sendJson(
          res,
          200,
          await repository.getShowtimesForCinema({ cinemaId, dateKey, origin: parseOrigin(q) })
        );
        return;
      }
      const cinemaMatch = pathname.match(/^\/api\/cinemas\/([^/]+)$/);
      if (cinemaMatch) {
        const cinemaId = decodeURIComponent(cinemaMatch[1]);
        const cinema = await repository.getCinemaById(cinemaId, parseOrigin(q));
        if (!cinema) {
          sendJson(res, 404, { error: 'CINEMA_NOT_FOUND', cinemaId });
          return;
        }
        sendJson(res, 200, cinema);
        return;
      }
      if (pathname === '/api/showtimes') {
        const movieId = q.get('movieId') || '';
        const cityId = q.get('cityId') || '';
        const dateKey = q.get('dateKey') || '';
        if (!movieId || !cityId || !isValidIsoDate(dateKey)) {
          sendJson(res, 400, {
            error: 'INVALID_PARAMS',
            message: 'movieId, cityId, and YYYY-MM-DD dateKey are required.',
          });
          return;
        }
        sendJson(
          res,
          200,
          await repository.getShowtimeOffers({
            movieId,
            cityId,
            dateKey,
            language: q.get('language') || undefined,
            locality: q.get('locality') || undefined,
            coordinates: parseCoords(q),
            originLabel: q.get('originLabel') || undefined,
          })
        );
        return;
      }
      if (pathname === '/api/city-showtimes') {
        const cityId = q.get('cityId') || '';
        const dateKey = q.get('dateKey') || '';
        if (!cityId || !isValidIsoDate(dateKey)) {
          sendJson(res, 400, {
            error: 'INVALID_PARAMS',
            message: 'cityId and YYYY-MM-DD dateKey are required.',
          });
          return;
        }
        sendJson(
          res,
          200,
          await repository.getShowtimesByCity({
            cityId,
            dateKey,
            locality: q.get('locality') || undefined,
            coordinates: parseCoords(q),
            originLabel: q.get('originLabel') || undefined,
          })
        );
        return;
      }
      if (pathname === '/api/deals') {
        const cityId = q.get('cityId') || '';
        if (!cityId) {
          sendJson(res, 400, { error: 'MISSING_CITY_ID', message: 'cityId query parameter is required.' });
          return;
        }
        sendJson(res, 200, await repository.getDealsByCity(cityId, q.get('locality') || undefined));
        return;
      }
      if (pathname === '/api/search') {
        const cityId = q.get('cityId') || '';
        const queryText = q.get('q') || '';
        if (!cityId) {
          sendJson(res, 400, { error: 'MISSING_CITY_ID', message: 'cityId query parameter is required.' });
          return;
        }
        sendJson(
          res,
          200,
          await repository.search(queryText, cityId, {
            locality: q.get('locality') || undefined,
            coordinates: parseCoords(q),
            originLabel: q.get('originLabel') || undefined,
          })
        );
        return;
      }
    } catch (err) {
      // Never leak raw SQL, stack traces, or DB credentials to HTTP clients
      sendJson(res, 500, {
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Database request failed.',
        timestamp: new Date().toISOString(),
      });
    }
  });

  // Explicit HTTP timeouts to harden against slowloris / hung connections
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  if (pool) {
    server.on('close', () => {
      pool.end().catch(() => {});
    });
  }

  return server;
}

// Run directly via `node server/cinemaProxySkeleton.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createProxyServer();
  const dbActive = Boolean(process.env.DATABASE_URL?.trim());
  server.listen(PORT, '127.0.0.1', () => {
    console.log(
      `[CineCompare Proxy Skeleton] Listening on http://127.0.0.1:${PORT} (${
        dbActive ? `optional PostgreSQL mode, scope=${resolveDbDataScope()}` : 'unconfigured — returns 501'
      })`
    );
  });
}
