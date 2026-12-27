import assert from 'node:assert/strict';
import { createTmdbMetadataConnector, TmdbConfigError } from '../server/sync/connectors/tmdbConnector.mjs';
import { VERIFIED_IN_CBFC_LABELS } from '../server/sync/contracts.mjs';
import {
  createPostgresMetadataStore,
  syncMetadataProvider,
  validateProviderMovieRecord,
} from '../server/sync/metadataStore.mjs';
import { parseTmdbSyncArgs, runTmdbSyncCli } from '../server/sync/syncTmdb.mjs';
import { createCinemaDbRepository } from '../server/db/repository.mjs';

const FAKE_TOKEN = 'test_secret_token_never_leak_987654';

function makeMovie(overrides = {}) {
  return {
    externalId: '101',
    movieKey: 'tmdb-101',
    slug: 'sample-movie-101',
    title: 'Sample Movie',
    tagline: 'Test tagline',
    overview: 'Test overview',
    genres: ['Drama'],
    languages: ['Hindi'],
    primaryLanguage: 'Hindi',
    originalLanguage: 'hi',
    rating: 7.4,
    certification: null,
    durationMinutes: null,
    releaseDate: '2026-12-04',
    releaseStatus: 'now_showing',
    posterPath: '/poster.jpg',
    backdropPath: '/backdrop.jpg',
    posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/backdrop.jpg',
    director: 'Sample Director',
    cast: ['Actor A', 'Actor B'],
    dataSource: 'provider',
    isDemo: false,
    ...overrides,
  };
}

function makeFakePgPool({ failOnInsertCall = 0 } = {}) {
  const queries = [];
  let released = 0;
  let ended = 0;
  let movieInsertAttempts = 0;
  let runSeq = 1;

  const handleQuery = async (sql, params = []) => {
    const text = String(sql);
    queries.push({ text, params });

    if (/INSERT INTO sync_runs/i.test(text)) {
      return { rows: [{ id: `run-${runSeq++}` }] };
    }
    if (/INSERT INTO provider_movie_metadata/i.test(text)) {
      movieInsertAttempts += 1;
      if (failOnInsertCall > 0 && movieInsertAttempts === failOnInsertCall) {
        throw new Error(`simulated DB write error containing Bearer ${FAKE_TOKEN}`);
      }
      return { rows: [{ id: `uuid-${params[1]}` }] };
    }
    return { rows: [] };
  };

  const client = {
    query: handleQuery,
    release() {
      released += 1;
    },
  };

  const pool = {
    query: handleQuery,
    async connect() {
      return client;
    },
    async end() {
      ended += 1;
    },
  };

  return {
    pool,
    queries,
    getReleased: () => released,
    getEnded: () => ended,
  };
}

async function runTests() {
  const results = [];

  // 1. CLI argument parsing & bounded pagination
  {
    assert.deepEqual(parseTmdbSyncArgs([], {}), {
      dryRun: false,
      maxPages: 1,
      enrichDetails: false,
    });
    assert.deepEqual(parseTmdbSyncArgs(['--dry-run', '--pages=99', '--enrich-details'], {}), {
      dryRun: true,
      maxPages: 5,
      enrichDetails: true,
    });
    assert.deepEqual(parseTmdbSyncArgs(['--pages=0'], {}), {
      dryRun: false,
      maxPages: 1,
      enrichDetails: false,
    });
    assert.deepEqual(parseTmdbSyncArgs(['--pages=abc'], { TMDB_MAX_PAGES: '3' }), {
      dryRun: false,
      maxPages: 1,
      enrichDetails: false,
    });
    assert.deepEqual(parseTmdbSyncArgs(['--pages=3'], {}), {
      dryRun: false,
      maxPages: 3,
      enrichDetails: false,
    });
    assert.deepEqual(
      parseTmdbSyncArgs(['--no-enrich-details'], { TMDB_MAX_PAGES: '8', TMDB_ENRICH_DETAILS: 'true' }),
      { dryRun: false, maxPages: 5, enrichDetails: false }
    );
    results.push('CLI arg parsing & bounded pagination (1..5)');
  }

  // 2. Record validation & exact Indian CBFC allowlist
  {
    const expectedLabels = ['U', 'UA', 'U/A', 'UA 7+', 'UA 13+', 'UA 16+', 'A', 'S'];
    assert.deepEqual([...VERIFIED_IN_CBFC_LABELS], expectedLabels);

    for (const label of expectedLabels) {
      assert.equal(validateProviderMovieRecord(makeMovie({ certification: label })).valid, true);
    }
    assert.equal(
      validateProviderMovieRecord(makeMovie({ durationMinutes: null, certification: null })).valid,
      true
    );
    assert.equal(
      validateProviderMovieRecord(makeMovie({ durationMinutes: 142, certification: undefined })).valid,
      true
    );

    const rejectedCases = [
      [{ certification: 'PG-13' }, 'unverified_certification_label'],
      [{ certification: 'NR' }, 'unverified_certification_label'],
      [{ certification: '' }, 'unverified_certification_label'],
      [{ certification: 'U/A 13+' }, 'unverified_certification_label'],
      [{ durationMinutes: 0 }, 'invalid_duration_minutes'],
      [{ durationMinutes: -5 }, 'invalid_duration_minutes'],
      [{ durationMinutes: 120.5 }, 'invalid_duration_minutes'],
      [{ durationMinutes: '120' }, 'invalid_duration_minutes'],
      [{ dataSource: 'demo' }, 'non_provider_scope_rejected'],
      [{ isDemo: true }, 'non_provider_scope_rejected'],
      [{ releaseDate: '2026-99-01' }, 'invalid_release_date'],
      [{ releaseDate: null }, 'invalid_release_date'],
      [{ externalId: '' }, 'missing_external_id'],
      [{ movieKey: '   ' }, 'missing_movie_key'],
      [{ slug: '' }, 'missing_slug'],
      [{ title: '' }, 'missing_title'],
    ];
    for (const [patch, reason] of rejectedCases) {
      const check = validateProviderMovieRecord(makeMovie(patch));
      assert.equal(check.valid, false, `Expected rejection for ${JSON.stringify(patch)}`);
      assert.equal(check.reason, reason);
    }
    results.push('Exact 8-label CBFC allowlist & strict record validation');
  }

  // 3. Dry-run mode never connects to PostgreSQL
  {
    let poolCalled = false;
    const summary = await runTmdbSyncCli({
      argv: ['--dry-run', '--pages=2'],
      env: {
        TMDB_API_READ_TOKEN: FAKE_TOKEN,
        TMDB_COMMERCIAL_LICENSE_VERIFIED: 'true',
      },
      poolFactory: () => {
        poolCalled = true;
        throw new Error('poolFactory must not be called in --dry-run');
      },
      connectorFactory: () => ({
        isConfigured: () => ({ configured: true }),
        fetchMovieCatalog: async () => ({
          providerName: 'tmdb',
          fetchedAt: '2026-12-27T10:00:00.000Z',
          attributionText: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
          attributionUrl: 'https://www.themoviedb.org/',
          duplicatesSkipped: 1,
          invalidRecords: [{ externalId: 'bad-1', reason: 'missing_title' }],
          movies: [
            makeMovie({ externalId: '1', movieKey: 'tmdb-1', certification: 'U/A', durationMinutes: 130 }),
            makeMovie({ externalId: '2', movieKey: 'tmdb-2', certification: null, durationMinutes: null }),
            makeMovie({ externalId: '2', movieKey: 'tmdb-2', certification: null, durationMinutes: null }), // duplicate
            makeMovie({ externalId: '3', movieKey: 'tmdb-3', certification: 'PG-13' }), // skipped
          ],
        }),
      }),
    });

    assert.equal(poolCalled, false);
    assert.equal(summary.mode, 'dry-run');
    assert.equal(summary.status, 'partial');
    assert.equal(summary.recordsUpserted, 0);
    assert.equal(summary.wouldUpsert, 2);
    assert.equal(summary.skippedCount, 1);
    assert.equal(summary.duplicatesSkipped, 1);
    assert.equal(summary.invalidCount, 1);
    assert.equal(summary.dataSource, 'provider');
    assert.equal(summary.isDemo, false);
    assert.equal(summary.maxPages, 2);
    assert.equal(JSON.stringify(summary).includes(FAKE_TOKEN), false);
    results.push('Dry-run validates & counts without connecting to PostgreSQL');
  }

  // 4. Missing credentials & missing DATABASE_URL fail safely without token leak
  {
    await assert.rejects(
      () => runTmdbSyncCli({ argv: ['--dry-run'], env: {} }),
      (err) => err instanceof TmdbConfigError && err.code === 'MISSING_CREDENTIALS'
    );
    await assert.rejects(
      () => runTmdbSyncCli({ argv: ['--dry-run'], env: { TMDB_API_READ_TOKEN: FAKE_TOKEN } }),
      (err) =>
        err instanceof TmdbConfigError &&
        err.code === 'COMMERCIAL_LICENSE_UNVERIFIED' &&
        !err.message.includes(FAKE_TOKEN)
    );
    let poolCalled = false;
    await assert.rejects(
      () =>
        runTmdbSyncCli({
          argv: [],
          env: {
            TMDB_API_READ_TOKEN: FAKE_TOKEN,
            TMDB_COMMERCIAL_LICENSE_VERIFIED: 'true',
          },
          poolFactory: () => {
            poolCalled = true;
            throw new Error('should not connect');
          },
        }),
      (err) => /DATABASE_URL is required/i.test(err.message) && !err.message.includes(FAKE_TOKEN)
    );
    assert.equal(poolCalled, false);
    results.push('Missing credentials & missing DATABASE_URL fail safely');
  }

  // 5. Upsert SQL preserves existing valid metadata (COALESCE / no DELETE) & deduplicates batches
  {
    const db = makeFakePgPool();
    const store = createPostgresMetadataStore(db.pool);
    const res = await store.upsertMovies({
      providerName: 'tmdb',
      fetchedAt: '2026-12-27T12:00:00.000Z',
      movies: [
        makeMovie({
          externalId: '501',
          movieKey: 'tmdb-501',
          durationMinutes: null,
          certification: null,
          tagline: '',
          overview: '',
          genres: [],
          cast: [],
          director: '',
        }),
        // duplicate external ID inside same batch
        makeMovie({ externalId: '501', movieKey: 'tmdb-501', title: 'Duplicate Entry' }),
      ],
    });

    assert.equal(res.upserted, 1);
    assert.equal(res.skippedIncomplete.length, 0);
    assert.equal(db.getReleased(), 1);

    const metaInserts = db.queries.filter((q) => /INSERT INTO provider_movie_metadata/i.test(q.text));
    assert.equal(metaInserts.length, 1);
    assert.match(metaInserts[0].text, /ON CONFLICT \(provider_name, external_id\) DO UPDATE/i);
    assert.match(metaInserts[0].text, /COALESCE\(NULLIF\(EXCLUDED\.overview,\s*''\),\s*provider_movie_metadata\.overview\)/i);
    assert.match(metaInserts[0].text, /jsonb_array_length\(EXCLUDED\.genres\)\s*>\s*0/i);
    assert.match(metaInserts[0].text, /provider_movie_metadata\.raw_format \|\| EXCLUDED\.raw_format/i);
    assert.equal(metaInserts[0].params[3], null); // empty overview stored as NULL
    assert.equal(metaInserts[0].params[5], 'hi'); // original_language preserved
    assert.equal(metaInserts[0].params[7], '/poster.jpg'); // safe relative poster_path
    assert.equal(metaInserts[0].params[8], '/backdrop.jpg'); // safe relative backdrop_path
    const rawFormat = JSON.parse(metaInserts[0].params[12]);
    assert.equal('certification' in rawFormat, false); // null cert omitted so merge never wipes existing
    assert.equal('durationMinutes' in rawFormat, false); // null runtime omitted so merge never wipes existing
    assert.equal('tagline' in rawFormat, false);
    assert.equal('cast' in rawFormat, false);
    assert.equal('director' in rawFormat, false);
    assert.equal(
      db.queries.some((q) => /\bDELETE\s+FROM\b/i.test(q.text)),
      false,
      'Metadata store must never DELETE existing valid metadata'
    );
    assert.equal(
      db.queries.some((q) =>
        /\b(INSERT INTO|UPDATE)\s+(movies|provider_external_ids|provider_movie_match_reviews|showtimes)\b/i.test(
          q.text
        )
      ),
      false,
      'Metadata store must NEVER write directly to canonical movies, external IDs, reviews, or showtimes'
    );
    results.push('Isolated provider_movie_metadata upsert, dedup, JSONB merge & zero canonical writes');
  }

  // 6. Demo/provider isolation & last_success_at safety
  {
    const db = makeFakePgPool();
    const store = createPostgresMetadataStore(db.pool);
    await assert.rejects(
      () =>
        store.upsertMovies({
          providerName: 'tmdb',
          fetchedAt: '2026-12-27T12:00:00.000Z',
          movies: [makeMovie({ dataSource: 'demo', isDemo: true })],
        }),
      /Refusing to write non-provider metadata record/
    );
    assert.equal(db.queries.some((q) => /^ROLLBACK$/i.test(q.text.trim())), true);
    assert.equal(
      db.queries.some((q) => /INSERT INTO (movies|provider_movie_metadata)/i.test(q.text)),
      false
    );
    assert.equal(db.getReleased(), 1);

    // Zero-upsert partial run must NOT update last_success_at
    await store.recordRunFinish({
      syncRunId: 'run-x',
      providerName: 'tmdb',
      status: 'partial',
      recordsRead: 2,
      recordsUpserted: 0,
      errorCount: 1,
      errorSummary: { invalidCount: 1 },
    });
    const lastSuccessQueriesAfterZeroPartial = db.queries.filter((q) =>
      /SET last_success_at\s*=/i.test(q.text)
    );
    assert.equal(lastSuccessQueriesAfterZeroPartial.length, 0);
    assert.equal(
      db.queries.some((q) => /consecutive_failures\s*=\s*consecutive_failures\s*\+\s*1/i.test(q.text)),
      true
    );

    // Partial run WITH persisted rows DOES update last_success_at
    await store.recordRunFinish({
      syncRunId: 'run-y',
      providerName: 'tmdb',
      status: 'partial',
      recordsRead: 2,
      recordsUpserted: 1,
      errorCount: 1,
      errorSummary: { invalidCount: 1 },
    });
    assert.equal(
      db.queries.filter((q) => /SET last_success_at\s*=/i.test(q.text)).length,
      1
    );
    results.push('Demo/provider isolation & last_success_at safety');
  }

  // 7. API 401 failure redaction + 429/503 recovery through real connector
  {
    const dbFail = makeFakePgPool();
    await assert.rejects(
      () =>
        runTmdbSyncCli({
          argv: [],
          env: {
            DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/cinecompare_test',
            TMDB_API_READ_TOKEN: FAKE_TOKEN,
            TMDB_COMMERCIAL_LICENSE_VERIFIED: 'true',
          },
          poolFactory: () => dbFail.pool,
          connectorFactory: ({ env, maxPages, enrichDetails }) =>
            createTmdbMetadataConnector({
              env,
              maxPages,
              enrichDetails,
              minIntervalMs: 0,
              retryBackoffBaseMs: 1,
              fetchFn: async () =>
                new Response(`Unauthorized Bearer ${FAKE_TOKEN}`, { status: 401 }),
            }),
        }),
      (err) => !String(err?.message ?? '').includes(FAKE_TOKEN)
    );
    assert.equal(dbFail.getEnded(), 1);
    assert.equal(dbFail.queries.some((q) => /\bDELETE\s+FROM\b/i.test(q.text)), false);
    assert.equal(dbFail.queries.some((q) => /SET last_success_at\s*=/i.test(q.text)), false);
    const failRunUpdate = dbFail.queries.find((q) => /UPDATE sync_runs/i.test(q.text));
    assert.equal(failRunUpdate.params[1], 'failed');
    assert.equal(String(failRunUpdate.params[5]).includes(FAKE_TOKEN), false);

    // Recovery after transient 503 on genre list
    const dbRecover = makeFakePgPool();
    let genreCalls = 0;
    const summary = await runTmdbSyncCli({
      argv: ['--pages=1'],
      env: {
        DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/cinecompare_test',
        TMDB_API_READ_TOKEN: FAKE_TOKEN,
        TMDB_COMMERCIAL_LICENSE_VERIFIED: 'true',
      },
      poolFactory: () => dbRecover.pool,
      connectorFactory: ({ env, maxPages, enrichDetails }) =>
        createTmdbMetadataConnector({
          env,
          maxPages,
          enrichDetails,
          minIntervalMs: 0,
          retryBackoffBaseMs: 1,
          fetchFn: async (url) => {
            const u = String(url);
            if (u.includes('/genre/movie/list')) {
              genreCalls += 1;
              if (genreCalls === 1) return new Response('Service Unavailable', { status: 503 });
              return new Response(JSON.stringify({ genres: [{ id: 18, name: 'Drama' }] }), {
                status: 200,
              });
            }
            if (u.includes('/movie/now_playing')) {
              return new Response(
                JSON.stringify({
                  results: [
                    {
                      id: 777,
                      title: 'Recovered Title',
                      overview: 'Recovered overview',
                      release_date: '2026-12-10',
                      genre_ids: [18],
                      original_language: 'hi',
                      vote_average: 7.1,
                      poster_path: '/abc.jpg',
                      backdrop_path: '/def.jpg',
                    },
                  ],
                }),
                { status: 200 }
              );
            }
            return new Response(JSON.stringify({ results: [] }), { status: 200 });
          },
        }),
    });
    assert.equal(genreCalls, 2);
    assert.equal(summary.status, 'succeeded');
    assert.equal(summary.recordsUpserted, 1);
    assert.equal(summary.targetTable, 'provider_movie_metadata');
    assert.equal(summary.requiresManualReview, true);
    assert.equal(dbRecover.getEnded(), 1);
    assert.equal(
      dbRecover.queries.some((q) => /SET last_success_at\s*=/i.test(q.text)),
      true
    );
    results.push('API 401 failure redaction & 503 retry recovery');
  }

  // 8. Database write failure triggers ROLLBACK, client.release(), pool.end(), redacted sync_runs
  {
    const db = makeFakePgPool({ failOnInsertCall: 1 });
    await assert.rejects(
      () =>
        runTmdbSyncCli({
          argv: [],
          env: {
            DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/cinecompare_test',
            TMDB_API_READ_TOKEN: FAKE_TOKEN,
            TMDB_COMMERCIAL_LICENSE_VERIFIED: 'true',
          },
          poolFactory: () => db.pool,
          connectorFactory: () => ({
            providerName: 'tmdb',
            dataSource: 'provider',
            displayName: 'TMDB (Movie Metadata Only)',
            capabilities: {
              hasMetadata: true,
              hasShowtimes: false,
              hasPricing: false,
              hasSeatAvailability: false,
            },
            ttlMinutes: 1440,
            attributionText: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
            attributionUrl: 'https://www.themoviedb.org/',
            isConfigured: () => ({ configured: true }),
            fetchMovieCatalog: async () => ({
              providerName: 'tmdb',
              fetchedAt: '2026-12-27T12:00:00.000Z',
              attributionText: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
              attributionUrl: 'https://www.themoviedb.org/',
              duplicatesSkipped: 0,
              invalidRecords: [],
              movies: [makeMovie()],
            }),
          }),
        }),
      /simulated DB write error/
    );
    assert.equal(db.queries.some((q) => /^ROLLBACK$/i.test(q.text.trim())), true);
    assert.equal(db.getReleased(), 1);
    assert.equal(db.getEnded(), 1);
    const runUpdate = db.queries.find((q) => /UPDATE sync_runs/i.test(q.text));
    assert.equal(runUpdate.params[1], 'failed');
    assert.equal(String(runUpdate.params[5]).includes(FAKE_TOKEN), false);
    assert.equal(db.queries.some((q) => /SET last_success_at\s*=/i.test(q.text)), false);
    results.push('DB failure ROLLBACK, cleanup & redacted sync_runs');
  }

  // 9. Repository mapMovieRow preserves NULL duration_minutes & certification (no Number(null) === 0 bug)
  {
    const mockRepoPool = {
      async query(sql) {
        const text = String(sql);
        if (/FROM movies m/i.test(text)) {
          return {
            rows: [
              {
                id: 'uuid-1',
                movie_key: 'tmdb-777',
                slug: 'recovered-title-777',
                title: 'Recovered Title',
                tagline: '',
                synopsis: 'Recovered overview',
                genres: ['Drama'],
                languages: ['Hindi'],
                primary_language: 'Hindi',
                rating: 7.1,
                certification: null,
                duration_minutes: null,
                release_date: '2026-12-10',
                release_status: 'now_showing',
                formats: [],
                poster_url: null,
                backdrop_url: null,
                poster_theme: null,
                hero_layout: null,
                director: '',
                cast_names: [],
                is_featured: false,
                is_trending: false,
                seed_base_price_paise: null,
                accent_color: '#d4af37',
                data_source: 'provider',
                is_demo: false,
                provider_name: 'tmdb',
                last_synced_at: '2026-12-27T12:00:00.000Z',
                updated_at: '2026-12-27T12:00:00.000Z',
                attribution_text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
                attribution_url: 'https://www.themoviedb.org/',
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const repo = createCinemaDbRepository(mockRepoPool, { dataSource: 'provider' });
    const movies = await repo.getMovies();
    assert.equal(movies.length, 1);
    assert.equal(movies[0].durationMinutes, null);
    assert.equal(movies[0].certification, null);
    assert.equal(movies[0].startingPriceInr, null);
    assert.equal(
      movies[0].sourceMeta.attributionText,
      'This product uses the TMDB API but is not endorsed or certified by TMDB.'
    );
    assert.equal(movies[0].sourceMeta.attributionUrl, 'https://www.themoviedb.org/');
    results.push('Repository preserves NULL runtime/cert & attaches TMDB attribution');
  }

  console.log('--- CINECOMPARE TMDB SYNC CLI CHECK REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, 0 failed`);
}

runTests().catch((err) => {
  console.error('FAIL  tmdb-sync-cli-check:', err);
  process.exit(1);
});
