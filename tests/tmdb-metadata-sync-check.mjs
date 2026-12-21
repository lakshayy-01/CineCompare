import { createTmdbMetadataSync, TMDB_PROVIDER_NAME } from '../server/providers/tmdb/sync.mjs';

const calls = [];
const pool = {
  async connect() {
    return {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (/INSERT INTO provider_movie_metadata/.test(sql)) {
          return { rows: [{ id: 'metadata-1', provider_name: params[0], external_id: params[1], title: params[2], fetched_at: new Date().toISOString() }] };
        }
        return { rows: [] };
      },
      release() { calls.push({ sql: 'RELEASE' }); },
    };
  },
};

let attempts = 0;
const client = {
  async getMovie(id) {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('rate limited');
      error.status = 429;
      throw error;
    }
    return {
      id, title: 'Test Film', overview: 'A test overview',
      release_date: '2026-01-02', original_language: 'hi',
      genres: [{ id: 18, name: 'Drama' }],
      poster_path: '/poster.jpg', backdrop_path: null,
    };
  },
};

const sync = createTmdbMetadataSync({
  client, pool, enabled: true, maxRetries: 1,
  sleep: async () => {},
});
const saved = await sync.syncMovie(123);
if (attempts !== 2) throw new Error('Expected one bounded retry after HTTP 429.');
if (saved.title !== 'Test Film' || saved.provider_name !== TMDB_PROVIDER_NAME || !saved.metadataOnly) {
  throw new Error('Expected isolated metadata record result.');
}
if (!calls.some((c) => /INSERT INTO provider_registry/.test(c.sql)) ||
    !calls.some((c) => /INSERT INTO provider_movie_metadata/.test(c.sql)) ||
    !calls.some((c) => c.sql === 'COMMIT') || !calls.some((c) => c.sql === 'RELEASE')) {
  throw new Error('Expected provider registration, metadata upsert, transaction commit and release.');
}
if (calls.some((c) => /INSERT INTO movies|INSERT INTO showtimes|UPDATE movies|UPDATE showtimes/i.test(c.sql))) {
  throw new Error('TMDB metadata sync must not mutate canonical movies or showtimes.');
}

let disabled = false;
try {
  await createTmdbMetadataSync({ client, pool, enabled: false }).syncMovie(123);
} catch {
  disabled = true;
}
if (!disabled) throw new Error('Sync must remain disabled unless explicitly enabled.');

console.log('[tmdb-metadata-sync-check] PASS (transaction, retry, isolation, disabled-by-default)');
