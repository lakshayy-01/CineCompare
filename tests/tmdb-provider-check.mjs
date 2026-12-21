import { createTmdbClient, TmdbConfigError, TmdbHttpError } from '../server/providers/tmdb/client.mjs';
import { normalizeTmdbMovie } from '../server/providers/tmdb/normalizer.mjs';

const errors = [];
const assert = (condition, message) => { if (!condition) errors.push(message); };

async function run() {
  let missingKeyRejected = false;
  try {
    await createTmdbClient({ enabled: true, token: '', fetchImpl: async () => { throw new Error('must not call'); } }).getMovie(11);
  } catch (error) { missingKeyRejected = error instanceof TmdbConfigError; }
  assert(missingKeyRejected, 'Missing token must fail closed before network access');

  let disabledRejected = false;
  try {
    await createTmdbClient({ enabled: false, token: 'test-token', fetchImpl: async () => { throw new Error('must not call'); } }).getMovie(11);
  } catch (error) { disabledRejected = error instanceof TmdbConfigError; }
  assert(disabledRejected, 'Provider must remain disabled by default');

  let request;
  const client = createTmdbClient({
    enabled: true,
    token: 'test-secret',
    fetchImpl: async (url, init) => {
      request = { url, init };
      return { ok: true, json: async () => ({ id: 11, title: 'Example', release_date: '2026-05-01' }) };
    },
  });
  const payload = await client.getMovie(11);
  assert(payload.title === 'Example', 'Mock TMDB response should be returned');
  assert(request.init.headers.Authorization === 'Bearer test-secret', 'Bearer token should be sent server-side');

  const normalized = normalizeTmdbMovie({
    id: 11, title: ' Example ', release_date: 'invalid', runtime: null,
    genres: [{ id: 28, name: 'Action' }, { id: 'bad', name: 'Ignore' }],
    poster_path: '/poster.jpg', backdrop_path: 'https://untrusted.invalid/file.jpg',
  });
  assert(normalized.title === 'Example', 'Title should be trimmed');
  assert(normalized.releaseDate === null, 'Invalid release date should stay null');
  assert(normalized.genres.length === 1, 'Invalid genre entries should be discarded');
  assert(normalized.posterPath === '/poster.jpg', 'Valid TMDB image path should be retained');
  assert(normalized.backdropPath === null, 'Absolute image URLs should not be trusted');
  assert(!('certification' in normalized) && !('durationMinutes' in normalized) && !('releaseStatus' in normalized),
    'Normalizer must not invent Indian certification, runtime, or cinema showing status');

  let httpError;
  try {
    await createTmdbClient({ enabled: true, token: 'x', fetchImpl: async () => ({ ok: false, status: 429 }) }).getMovie(1);
  } catch (error) { httpError = error; }
  assert(httpError instanceof TmdbHttpError && httpError.retryable, '429 should be classified as retryable');

  let invalidRejected = false;
  try { normalizeTmdbMovie({ id: 0, title: '' }); } catch { invalidRejected = true; }
  assert(invalidRejected, 'Invalid metadata identity must be rejected');

  if (errors.length) {
    console.error('[tmdb-provider-check] FAILED');
    for (const error of errors) console.error(` - ${error}`);
    process.exitCode = 1;
  } else {
    console.log('[tmdb-provider-check] PASS (6 checks)');
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
