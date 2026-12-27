/**
 * Automated tests for Phase 6D.3 TMDB Metadata Provider Preparation.
 *
 * NOTE: All mocked TMDB responses and tokens below exist STRICTLY inside this
 * test file. Zero live API calls are made and no fake data is exposed in server/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createTmdbMetadataConnector,
  getTmdbConfigStatus,
  normalizeTmdbMovie,
  TMDB_ATTRIBUTION_TEXT,
  TMDB_ATTRIBUTION_URL,
  TmdbConfigError,
  TmdbRequestError,
} from '../server/sync/connectors/tmdbConnector.mjs';
import { validateMetadataConnector } from '../server/sync/contracts.mjs';
import { syncMetadataProvider } from '../server/sync/metadataStore.mjs';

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

function createInMemoryMetadataStore() {
  const registry = new Map();
  const movies = new Map(); // `${dataSource}|${movieKey}` -> row
  const externalIds = new Map(); // `${provider}|${dataSource}|${entityType}|${externalId}` -> row
  const syncRuns = [];
  let seq = 0;

  return {
    registry,
    movies,
    externalIds,
    syncRuns,
    async upsertProviderRegistry(connector) {
      registry.set(connector.providerName, {
        provider_name: connector.providerName,
        data_source: connector.dataSource,
        is_demo: false,
        display_name: connector.displayName,
        capabilities: connector.capabilities,
        attribution_text: connector.attributionText,
        attribution_url: connector.attributionUrl,
        consecutive_failures: 0,
      });
    },
    async recordRunStart(providerName) {
      const id = `meta-run-${++seq}`;
      syncRuns.push({ id, provider_name: providerName, status: 'running', error_summary: null });
      return id;
    },
    async upsertMovies({ providerName, movies: batch, fetchedAt }) {
      let upserted = 0;
      const skippedIncomplete = [];
      const validCerts = new Set(['U', 'UA 13+', 'UA 16+', 'A']);

      for (const m of batch) {
        if (m.dataSource !== 'provider' || m.isDemo !== false) {
          throw new Error('Demo/provider isolation violation.');
        }
        if (!Number.isInteger(m.durationMinutes) || m.durationMinutes <= 0 || !validCerts.has(m.certification)) {
          skippedIncomplete.push({
            externalId: m.externalId,
            movieKey: m.movieKey,
            reason: 'missing_runtime_or_certification',
          });
          continue;
        }
        const key = `provider|${m.movieKey}`;
        movies.set(key, { ...m, fetchedAt });
        externalIds.set(`${providerName}|provider|movie|${m.externalId}`, {
          internalKey: m.movieKey,
          externalId: m.externalId,
          slug: m.slug,
        });
        upserted++;
      }
      return { upserted, skippedIncomplete };
    },
    async recordRunFinish({ syncRunId, providerName, status, recordsRead, recordsUpserted, errorCount, errorSummary }) {
      const run = syncRuns.find((r) => r.id === syncRunId);
      if (run) {
        Object.assign(run, {
          status,
          records_read: recordsRead,
          records_upserted: recordsUpserted,
          error_count: errorCount,
          error_summary: errorSummary,
        });
      }
      const reg = registry.get(providerName);
      if (reg && status === 'failed') reg.consecutive_failures += 1;
    },
  };
}

async function main() {
  const results = [];
  const errors = [];
  const pass = (label, detail) => results.push({ label, detail });

  // 1. Missing credentials & unverified commercial license fail safely with clear errors
  const emptyStatus = getTmdbConfigStatus({});
  assert(
    !emptyStatus.configured && emptyStatus.code === 'MISSING_CREDENTIALS',
    'Missing credentials must disable TMDB connector',
    errors
  );
  const unlicensedStatus = getTmdbConfigStatus({
    TMDB_API_READ_TOKEN: 'synthetic_test_only_token',
    TMDB_COMMERCIAL_LICENSE_VERIFIED: 'false',
  });
  assert(
    !unlicensedStatus.configured && unlicensedStatus.code === 'COMMERCIAL_LICENSE_UNVERIFIED',
    'Unverified commercial license must disable TMDB connector',
    errors
  );

  let fetchCalledWhenDisabled = false;
  const disabledConnector = createTmdbMetadataConnector({
    env: {},
    fetchFn: async () => {
      fetchCalledWhenDisabled = true;
      return jsonResponse({});
    },
  });
  let threwMissingCreds = false;
  try {
    await disabledConnector.fetchMovieCatalog();
  } catch (e) {
    threwMissingCreds = e instanceof TmdbConfigError && e.code === 'MISSING_CREDENTIALS';
  }
  assert(
    threwMissingCreds && !fetchCalledWhenDisabled,
    'Disabled connector must throw TmdbConfigError without calling fetch',
    errors
  );
  pass('TMDB Missing Credentials & License Gate', 'Disabled safely with zero network calls');

  // 2. Contract validation (metadata-only, never claims showtimes)
  assert(validateMetadataConnector(disabledConnector) === true, 'TMDB connector failed metadata contract check', errors);
  assert(
    disabledConnector.capabilities.hasMetadata === true &&
      disabledConnector.capabilities.hasShowtimes === false &&
      disabledConnector.capabilities.hasBasePrice === false,
    'TMDB connector must declare metadata-only capabilities',
    errors
  );
  pass('TMDB Contract Validation', 'Metadata-only capabilities & HTTPS attribution URL verified');

  // 3. Invalid credentials (401) fail fast, sanitize token, never retry
  const fakeSecret = 'tmdb_synthetic_secret_do_not_leak_999';
  let authAttempts = 0;
  const authConnector = createTmdbMetadataConnector({
    apiReadToken: fakeSecret,
    commercialLicenseVerified: true,
    maxRetries: 3,
    minIntervalMs: 0,
    fetchFn: async () => {
      authAttempts++;
      return jsonResponse({ status_message: `Invalid Bearer ${fakeSecret}` }, 401);
    },
  });
  let authErr = null;
  try {
    await authConnector.fetchMovieCatalog();
  } catch (e) {
    authErr = e;
  }
  assert(
    authErr instanceof TmdbRequestError &&
      authErr.status === 401 &&
      authErr.code === 'UNAUTHORIZED' &&
      authAttempts === 1 &&
      !authErr.message.includes(fakeSecret),
    `Expected fast sanitized 401 failure, got attempts=${authAttempts}, msg=${authErr?.message}`,
    errors
  );
  pass('TMDB Invalid Credentials', '401 failed fast without retrying or leaking token');

  // 4. Successful mocked catalog response, genre/lang mapping, dedup, invalid records & attribution
  const fixedNow = new Date('2026-12-21T09:00:00Z');
  const mockFetch = async (urlStr) => {
    const u = String(urlStr);
    if (u.includes('/genre/movie/list')) {
      return jsonResponse({
        genres: [
          { id: 28, name: 'Action' },
          { id: 18, name: 'Drama' },
        ],
      });
    }
    if (u.includes('/movie/now_playing')) {
      return jsonResponse({
        results: [
          {
            id: 550101,
            title: 'Sample Monsoon Story',
            overview: 'Mocked test overview only.',
            release_date: '2026-12-10',
            genre_ids: [28, 18, 999],
            original_language: 'ta',
            poster_path: '/samplePoster1.jpg',
            backdrop_path: '/sampleBackdrop1.jpg',
            vote_average: 7.64,
          },
          // Malformed entry (missing release_date)
          {
            id: 550102,
            title: 'Missing Date Movie',
            release_date: '',
            original_language: 'hi',
          },
          // Unsafe poster path must be rejected -> null
          {
            id: 550103,
            title: 'Unsafe Poster Entry',
            release_date: '2026-12-18',
            original_language: 'te',
            poster_path: 'https://evil.example/x.jpg',
          },
        ],
      });
    }
    if (u.includes('/movie/upcoming')) {
      return jsonResponse({
        results: [
          // Duplicate TMDB ID across now_playing and upcoming
          {
            id: 550101,
            title: 'Sample Monsoon Story',
            release_date: '2026-12-10',
            original_language: 'ta',
          },
          {
            id: 550200,
            title: 'Future Horizon Sample',
            release_date: '2027-01-15',
            genre_ids: [18],
            original_language: 'hi',
            runtime: 138,
            vote_average: 0,
          },
        ],
      });
    }
    return jsonResponse({}, 404);
  };

  const okConnector = createTmdbMetadataConnector({
    apiReadToken: 'synthetic_test_only',
    commercialLicenseVerified: true,
    minIntervalMs: 0,
    nowFn: () => fixedNow,
    fetchFn: mockFetch,
  });

  const catalog = await okConnector.fetchMovieCatalog();
  const m1 = catalog.movies.find((m) => m.externalId === '550101');
  const m3 = catalog.movies.find((m) => m.externalId === '550103');
  const m4 = catalog.movies.find((m) => m.externalId === '550200');
  assert(
    catalog.movies.length === 3 &&
      catalog.duplicatesSkipped === 1 &&
      catalog.invalidRecords.length === 1 &&
      m1?.primaryLanguage === 'Tamil' &&
      m1.genres.length === 2 &&
      m1.posterUrl === 'https://image.tmdb.org/t/p/w500/samplePoster1.jpg' &&
      m1.backdropUrl === 'https://image.tmdb.org/t/p/w1280/sampleBackdrop1.jpg' &&
      m1.rating === 7.6 &&
      m1.seedBasePricePaise === null &&
      m1.certification === null &&
      m1.durationMinutes === null &&
      m1.dataSource === 'provider' &&
      m1.isDemo === false &&
      m1.sourceMeta.attributionText === TMDB_ATTRIBUTION_TEXT &&
      m1.sourceMeta.attributionUrl === TMDB_ATTRIBUTION_URL &&
      m1.sourceMeta.fetchedAt === fixedNow.toISOString() &&
      m3?.posterUrl === null &&
      m4?.releaseStatus === 'coming_soon' &&
      m4.rating === null &&
      m4.durationMinutes === 138,
    'Mocked catalog normalization, dedup, invalid handling, or attribution check failed',
    errors
  );
  pass('TMDB Normalization & Dedup', 'Genre/lang map, safe image URLs, null rating/cert/runtime, dedup & attribution');

  // 5. Provider/demo isolation & incomplete metadata skipped (never fabricated)
  const store = createInMemoryMetadataStore();
  store.movies.set('demo|kaveri-gold', { movieKey: 'kaveri-gold', dataSource: 'demo', isDemo: true, title: 'Kaveri Gold' });

  const syncRes = await syncMetadataProvider({ connector: okConnector, store });
  assert(
    syncRes.status === 'partial' &&
      syncRes.recordsUpserted === 0 &&
      syncRes.skippedIncomplete.length === 3 &&
      store.movies.get('demo|kaveri-gold')?.title === 'Kaveri Gold' &&
      store.registry.get('tmdb')?.attribution_text === TMDB_ATTRIBUTION_TEXT,
    `Expected demo preserved & incomplete list rows skipped without fabrication: ${JSON.stringify(syncRes)}`,
    errors
  );

  // Confirm normalizeTmdbMovie rejects invalid ID / missing title / bad date
  let invalidCount = 0;
  for (const bad of [{ id: -5, title: 'X', release_date: '2026-12-10' }, { id: 1, title: '', release_date: '2026-12-10' }, { id: 2, title: 'X', release_date: '2026-02-30' }]) {
    try {
      normalizeTmdbMovie(bad);
    } catch {
      invalidCount++;
    }
  }
  assert(invalidCount === 3, 'normalizeTmdbMovie failed to reject invalid payloads', errors);
  pass('TMDB Isolation & No Fabrication', 'Demo row untouched; missing runtime/cert skipped instead of faked');

  // 6. Timeout and retry behaviour (429 & timeout recover cleanly)
  let retryHits = 0;
  const retryConnector = createTmdbMetadataConnector({
    apiReadToken: 'synthetic_test_only',
    commercialLicenseVerified: true,
    timeoutMs: 30,
    maxRetries: 2,
    retryBackoffBaseMs: 5,
    minIntervalMs: 0,
    fetchFn: async (urlStr, init) => {
      if (String(urlStr).includes('/genre/movie/list')) {
        retryHits++;
        if (retryHits === 1) {
          // Force timeout
          return new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            }, { once: true });
          });
        }
        if (retryHits === 2) {
          return jsonResponse({}, 429, { 'retry-after': '0' });
        }
        return jsonResponse({ genres: [{ id: 18, name: 'Drama' }] });
      }
      return jsonResponse({ results: [] });
    },
  });
  const retryCatalog = await retryConnector.fetchMovieCatalog();
  assert(
    retryHits === 3 && Array.isArray(retryCatalog.movies),
    `Expected timeout + 429 recovery in 3 attempts, got ${retryHits}`,
    errors
  );
  pass('TMDB Timeout & Retry', 'Recovered cleanly from request timeout and HTTP 429');

  // 7. Frontend secret hygiene: zero TMDB token/connector imports in src/
  const srcDir = path.join(projectRoot, 'src');
  const walk = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(d, e.name);
      return e.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(e.name) ? [full] : [];
    });
  for (const file of walk(srcDir)) {
    const content = fs.readFileSync(file, 'utf8');
    assert(
      !content.includes('TMDB_API_READ_TOKEN') && !content.includes('tmdbConnector'),
      `TMDB server secret/connector leaked into frontend file ${file}`,
      errors
    );
  }
  pass('TMDB Frontend Hygiene', 'Zero TMDB token or connector references in src/');

  console.log('--- CINECOMPARE TMDB CONNECTOR TEST REPORT ---');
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
