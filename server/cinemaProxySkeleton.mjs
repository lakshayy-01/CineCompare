import http from 'node:http';
import { isIP } from 'node:net';
import { URL } from 'node:url';
import { createDbPool, resolveDbDataScope } from './db/client.mjs';
import { createCinemaDbRepository } from './db/repository.mjs';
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

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload, null, 2));
}

function sendOptions(res) {
  res.writeHead(204, {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end();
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
  let dbInitError = null;
  let dbScope = null;
  const rateLimitMax = resolvePositiveInteger(
    options.rateLimitMax ?? process.env.CINECOMPARE_RATE_LIMIT_MAX,
    120
  );
  const rateLimitWindowMs = resolvePositiveInteger(
    options.rateLimitWindowMs ?? process.env.CINECOMPARE_RATE_LIMIT_WINDOW_MS,
    60_000
  );
  const trustedProxyIps = parseTrustedProxyIps(
    options.trustedProxyIps ?? process.env.CINECOMPARE_TRUSTED_PROXY_IPS
  );
  const rateLimitBuckets = new Map();

  function consumeRateLimit(req, now = Date.now()) {
    // Forwarded client IPs are accepted only when the direct peer is allowlisted.
    const key = resolveClientIp(req, trustedProxyIps);
    let bucket = rateLimitBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + rateLimitWindowMs };
      rateLimitBuckets.set(key, bucket);
    }
    bucket.count += 1;

    // Bound memory use if the service receives many distinct peer addresses.
    if (rateLimitBuckets.size > 10_000) {
      for (const [address, entry] of rateLimitBuckets) {
        if (now >= entry.resetAt) rateLimitBuckets.delete(address);
      }
      if (rateLimitBuckets.size > 10_000) {
        const oldestKey = rateLimitBuckets.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== key) rateLimitBuckets.delete(oldestKey);
      }
    }

    return {
      allowed: bucket.count <= rateLimitMax,
      remaining: Math.max(0, rateLimitMax - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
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
    } catch (err) {
      dbInitError = err instanceof Error ? err.message : 'Database initialization error.';
    }
  } else if (repository) {
    dbScope = repository.dataSource ?? resolveDbDataScope(options.dataSource);
  }

  const server = http.createServer(async (req, res) => {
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

      // CORS preflight is not an application data request. It still receives
      // the same baseline security headers and can be rate-limited at the edge.
      if (req.method === 'OPTIONS') {
        sendOptions(res);
        return;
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

      if (req.method !== 'GET') {
        sendJson(res, 405, {
          error: 'METHOD_NOT_ALLOWED',
          message: 'Read-only proxy skeleton supports GET requests only.',
        });
        return;
      }

      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const pathname = url.pathname;
      const q = url.searchParams;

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
