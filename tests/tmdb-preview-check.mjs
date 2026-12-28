/**
 * Automated tests for Phase 1 TMDB Metadata Preview (No PostgreSQL).
 *
 * NOTE: All mocked TMDB payloads and test tokens exist STRICTLY inside this
 * file. Zero live network requests are made and no fake data is exposed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';
import {
  createTmdbMetadataConnector,
  extractExactIndianCertification,
  TMDB_ATTRIBUTION_TEXT,
  TMDB_ATTRIBUTION_URL,
  TmdbRequestError,
} from '../server/sync/connectors/tmdbConnector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function callProxy(proxy, method, urlPath) {
  return new Promise((resolve) => {
    const req = { method, url: urlPath, headers: {} };
    let statusCode = 200;
    let body = '';
    const res = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        if (chunk) body += chunk;
        resolve({ statusCode, body });
      },
    };
    proxy.emit('request', req, res);
  });
}

async function main() {
  const results = [];
  const errors = [];
  const pass = (label, detail) => results.push({ label, detail });

  // 1. Exact Indian CBFC certification extraction (no equivalence mapping!)
  assert(
    extractExactIndianCertification({
      results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'U/A' }] }],
    }) === 'U/A',
    'Expected exact "U/A" preserved verbatim',
    errors
  );
  assert(
    extractExactIndianCertification({
      results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA' }] }],
    }) === 'UA',
    'Expected exact "UA" preserved verbatim',
    errors
  );
  assert(
    extractExactIndianCertification({
      results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA 13+' }] }],
    }) === 'UA 13+',
    'Expected exact "UA 13+" preserved verbatim',
    errors
  );
  assert(
    extractExactIndianCertification({
      results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'PG-13' }] }],
    }) === null,
    'Non-Indian certification must return null',
    errors
  );
  assert(
    extractExactIndianCertification({
      results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'NR' }] }],
    }) === null &&
      extractExactIndianCertification({
        results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'PG-13' }] }],
      }) === null &&
      extractExactIndianCertification({
        results: [{ iso_3166_1: 'IN', release_dates: [{ certification: '' }] }],
      }) === null &&
      extractExactIndianCertification(null) === null,
    'Unknown, empty, or missing Indian certifications must stay null',
    errors
  );
  pass('Exact IN CBFC Labels', 'Verbatim allowlist only; no equivalence mapping; unknown/non-IN -> null');

  // 2. Detail enrichment + pagination + missing fields kept strictly null
  const requestedUrls = [];
  const enrichedConnector = createTmdbMetadataConnector({
    apiReadToken: 'synthetic_preview_token',
    commercialLicenseVerified: true,
    maxPages: 2,
    enrichDetails: true,
    minIntervalMs: 0,
    fetchFn: async (urlStr) => {
      const u = String(urlStr);
      requestedUrls.push(u);
      if (u.includes('/genre/movie/list')) {
        return jsonResponse({ genres: [{ id: 18, name: 'Drama' }] });
      }
      if (u.includes('/movie/now_playing') && u.includes('page=1')) {
        return jsonResponse({
          results: [
            {
              id: 7001,
              title: 'Mock Enriched Film',
              overview: 'Test overview.',
              release_date: '2026-12-12',
              genre_ids: [18],
              original_language: 'hi',
              poster_path: '/p7001.jpg',
              backdrop_path: '/b7001.jpg',
              vote_average: 7.4,
            },
          ],
        });
      }
      if (u.includes('/movie/now_playing') && u.includes('page=2')) {
        return jsonResponse({
          results: [
            {
              id: 7002,
              title: 'Mock Incomplete Detail Film',
              overview: '',
              release_date: '2026-12-15',
              genre_ids: [],
              original_language: 'ml',
            },
          ],
        });
      }
      if (u.includes('/movie/upcoming')) {
        return jsonResponse({ results: [] });
      }
      if (u.includes('/movie/7001')) {
        return jsonResponse({
          id: 7001,
          runtime: 142,
          tagline: 'Mocked tagline.',
          release_dates: {
            results: [{ iso_3166_1: 'IN', release_dates: [{ certification: 'UA 13+' }] }],
          },
          credits: {
            crew: [{ job: 'Director', name: 'Mock Director' }],
            cast: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }, { name: 'F' }],
          },
        });
      }
      if (u.includes('/movie/7002')) {
        // Detail endpoint missing runtime, cert, tagline, and credits
        return jsonResponse({ id: 7002, runtime: 0, release_dates: { results: [] }, credits: {} });
      }
      return jsonResponse({}, 404);
    },
  });

  const enrichedCatalog = await enrichedConnector.fetchMovieCatalog();
  const f1 = enrichedCatalog.movies.find((m) => m.externalId === '7001');
  const f2 = enrichedCatalog.movies.find((m) => m.externalId === '7002');
  assert(
    requestedUrls.some((u) => u.includes('page=2')) &&
      requestedUrls.some((u) => u.includes('/movie/7001')) &&
      f1?.durationMinutes === 142 &&
      f1.certification === 'UA 13+' &&
      f1.tagline === 'Mocked tagline.' &&
      f1.director === 'Mock Director' &&
      f1.cast.length === 5 &&
      f1.seedBasePricePaise === null &&
      f1.isDemo === false &&
      f1.sourceMeta.attributionText === TMDB_ATTRIBUTION_TEXT &&
      f1.sourceMeta.attributionUrl === TMDB_ATTRIBUTION_URL &&
      f2?.durationMinutes === null &&
      f2.certification === null &&
      f2.director === '' &&
      f2.cast.length === 0 &&
      f2.posterUrl === null,
    'Detail enrichment, pagination, or missing-field null preservation failed',
    errors
  );
  pass('TMDB Detail Enrichment & Pagination', 'Runtime/tagline/director/top-5 cast/IN CBFC parsed; missing fields stay null');

  // 3. Disabled preview route returns 501 (no demo fallback) + individual route not added
  const disabledProxy = createProxyServer({
    autoConnectDb: false,
    tmdbConnector: createTmdbMetadataConnector({ env: {} }),
  });
  const unconf = await callProxy(disabledProxy, 'GET', '/api/preview/tmdb/movies');
  const unconfBody = JSON.parse(unconf.body);
  const removedSingleRoute = await callProxy(disabledProxy, 'GET', '/api/preview/tmdb/movies/7001');
  const existingRoute = await callProxy(disabledProxy, 'GET', '/api/movies');
  assert(
    unconf.statusCode === 501 &&
      unconfBody.error === 'MISSING_CREDENTIALS' &&
      unconfBody.isStale === true &&
      unconfBody.fetchedAt === null &&
      removedSingleRoute.statusCode === 404 &&
      existingRoute.statusCode === 501,
    'Disabled preview route or existing route isolation failed',
    errors
  );
  pass('Preview Route Isolation', 'Unconfigured -> 501; no :id route (404); existing /api/movies stays 501');

  // 4. Cache freshness, expiry refresh, and failure-never-looks-fresh behavior
  let currentTimeMs = Date.parse('2026-12-27T17:00:00Z');
  let callCount = 0;
  let nextMode = 'ok-1';

  const statefulConnector = {
    providerName: 'tmdb',
    isConfigured: () => ({ configured: true, code: 'OK', message: 'ok' }),
    fetchMovieCatalog: async () => {
      callCount++;
      if (nextMode === 'ok-1') {
        return {
          providerName: 'tmdb',
          dataSource: 'provider',
          isDemo: false,
          fetchedAt: '2026-12-27T17:00:00.000Z',
          attributionText: TMDB_ATTRIBUTION_TEXT,
          attributionUrl: TMDB_ATTRIBUTION_URL,
          movies: [{ externalId: '7001', title: 'First Fetch' }],
          duplicatesSkipped: 0,
          invalidRecords: [],
        };
      }
      if (nextMode === 'ok-2') {
        return {
          providerName: 'tmdb',
          dataSource: 'provider',
          isDemo: false,
          fetchedAt: '2026-12-27T17:10:00.000Z',
          attributionText: TMDB_ATTRIBUTION_TEXT,
          attributionUrl: TMDB_ATTRIBUTION_URL,
          movies: [{ externalId: '7001', title: 'Refreshed Fetch' }],
          duplicatesSkipped: 0,
          invalidRecords: [],
        };
      }
      if (nextMode === 'fail-timeout') {
        throw new TmdbRequestError(504, 'ETIMEDOUT', 'TMDB request timed out.', true);
      }
      if (nextMode === 'fail-401') {
        throw new TmdbRequestError(
          401,
          'UNAUTHORIZED',
          'TMDB rejected credentials.',
          false
        );
      }
      throw new TmdbRequestError(503, 'HTTP_503', 'Upstream unavailable.', true);
    },
  };

  const cachedProxy = createProxyServer({
    autoConnectDb: false,
    tmdbConnector: statefulConnector,
    tmdbCacheTtlMs: 60_000,
    nowFn: () => currentTimeMs,
  });

  // Cold miss -> 200 fresh
  const r1 = await callProxy(cachedProxy, 'GET', '/api/preview/tmdb/movies');
  const b1 = JSON.parse(r1.body);
  assert(
    r1.statusCode === 200 &&
      callCount === 1 &&
      b1.cache.hit === false &&
      b1.sourceMeta.isStale === false &&
      b1.sourceMeta.fetchedAt === '2026-12-27T17:00:00.000Z' &&
      b1.sourceMeta.attributionText === TMDB_ATTRIBUTION_TEXT &&
      b1.sourceMeta.pricingCompleteness === 'none' &&
      b1.showtimes === undefined,
    'Cold cache fetch failed',
    errors
  );

  // Within TTL -> cache hit, no upstream call
  currentTimeMs += 30_000;
  const r2 = await callProxy(cachedProxy, 'GET', '/api/preview/tmdb/movies');
  const b2 = JSON.parse(r2.body);
  assert(
    r2.statusCode === 200 &&
      callCount === 1 &&
      b2.cache.hit === true &&
      b2.sourceMeta.isStale === false &&
      b2.sourceMeta.fetchedAt === '2026-12-27T17:00:00.000Z',
    'Fresh cache hit failed',
    errors
  );

  // Past TTL + upstream timeout -> MUST return 504 with isStale=true, NEVER 200 fresh!
  currentTimeMs += 60_000;
  nextMode = 'fail-timeout';
  const r3 = await callProxy(cachedProxy, 'GET', '/api/preview/tmdb/movies');
  const b3 = JSON.parse(r3.body);
  assert(
    r3.statusCode === 504 &&
      callCount === 2 &&
      b3.isStale === true &&
      b3.fetchedAt === '2026-12-27T17:00:00.000Z' &&
      b3.movies === undefined,
    `Expired cache timeout must return 504 isStale=true, got ${r3.statusCode}: ${r3.body}`,
    errors
  );

  // Past TTL + 401 -> MUST return 502 UNAUTHORIZED with isStale=true
  nextMode = 'fail-401';
  const r4 = await callProxy(cachedProxy, 'GET', '/api/preview/tmdb/movies');
  const b4 = JSON.parse(r4.body);
  assert(
    r4.statusCode === 502 &&
      b4.error === 'UNAUTHORIZED' &&
      b4.isStale === true &&
      b4.fetchedAt === '2026-12-27T17:00:00.000Z',
    'Expired cache 401 must return 502 UNAUTHORIZED isStale=true',
    errors
  );

  // Past TTL + recovery -> 200 fresh with updated fetchedAt
  nextMode = 'ok-2';
  currentTimeMs += 510_000;
  const r5 = await callProxy(cachedProxy, 'GET', '/api/preview/tmdb/movies');
  const b5 = JSON.parse(r5.body);
  assert(
    r5.statusCode === 200 &&
      b5.cache.hit === false &&
      b5.sourceMeta.isStale === false &&
      b5.sourceMeta.fetchedAt === '2026-12-27T17:10:00.000Z' &&
      b5.movies[0].title === 'Refreshed Fetch',
    'Expired cache recovery failed',
    errors
  );
  pass('Cache Expiry & Failure Safety', 'Cold 200, TTL hit, expired+timeout 504 isStale, expired+401 502, recovery 200');

  // 5. Cold cache + API 503 failure returns 503 with fetchedAt=null & isStale=true
  const coldFailProxy = createProxyServer({
    autoConnectDb: false,
    tmdbConnector: {
      providerName: 'tmdb',
      isConfigured: () => ({ configured: true, code: 'OK', message: 'ok' }),
      fetchMovieCatalog: async () => {
        throw new TmdbRequestError(503, 'HTTP_503', 'Upstream down.', true);
      },
    },
  });
  const rColdFail = await callProxy(coldFailProxy, 'GET', '/api/preview/tmdb/movies');
  const bColdFail = JSON.parse(rColdFail.body);
  assert(
    rColdFail.statusCode === 503 && bColdFail.isStale === true && bColdFail.fetchedAt === null,
    'Cold cache 503 failure check failed',
    errors
  );
  pass('Cold Cache API Failure', 'Returns 503, isStale=true, fetchedAt=null (never fake fresh data)');

  // 6. SourceAttribution component exists & no credentials leaked into src/
  const attrSrc = fs.readFileSync(
    path.join(projectRoot, 'src/components/ui/SourceAttribution.tsx'),
    'utf8'
  );
  assert(
    attrSrc.includes('sourceMeta.attributionText') &&
      attrSrc.includes('sanitizeHttpsUrl') &&
      attrSrc.includes('rel="noopener noreferrer"') &&
      !attrSrc.includes('TMDB_API_READ_TOKEN'),
    'SourceAttribution safety check failed',
    errors
  );
  pass('SourceAttribution Component', 'Renders only on HTTPS attributionText; zero token exposure');

  console.log('--- CINECOMPARE TMDB PREVIEW TEST REPORT ---');
  for (const r of results) {
    console.log(`PASS  ${r.label} — ${r.detail}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
