import { normalizeTmdbMovie } from './normalizer.mjs';

export const TMDB_PROVIDER_NAME = 'tmdb';
export const TMDB_ATTRIBUTION_TEXT = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
export const TMDB_ATTRIBUTION_URL = 'https://www.themoviedb.org/';

const RETRYABLE_STATUS = new Set([408, 429]);

function isRetryable(error) {
  return error?.retryable === true ||
    RETRYABLE_STATUS.has(Number(error?.status)) ||
    Number(error?.status) >= 500;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Operation aborted.'));
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason ?? new Error('Operation aborted.'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Explicit, server-only metadata sync. It never writes to canonical movies,
 * showtimes, cinema availability, bookings, or pricing tables.
 */
export function createTmdbMetadataSync({
  client,
  pool,
  enabled = process.env.TMDB_METADATA_SYNC_ENABLED === 'true',
  maxRetries = 2,
  baseDelayMs = 250,
  sleep = wait,
} = {}) {
  if (!client || typeof client.getMovie !== 'function') {
    throw new TypeError('A TMDB client with getMovie() is required.');
  }
  if (!pool || (typeof pool.connect !== 'function' && typeof pool.query !== 'function')) {
    throw new TypeError('A PostgreSQL pool or pool-like query client is required.');
  }

  async function fetchWithRetry(movieId, signal) {
    let attempt = 0;
    while (true) {
      try {
        return await client.getMovie(movieId, { signal });
      } catch (error) {
        if (!isRetryable(error) || attempt >= maxRetries || signal?.aborted) throw error;
        const delay = baseDelayMs * (2 ** attempt);
        attempt += 1;
        await sleep(delay, signal);
      }
    }
  }

  async function syncMovie(movieId, { signal } = {}) {
    if (!enabled) throw new Error('TMDB metadata sync is disabled.');
    const raw = await fetchWithRetry(movieId, signal);
    const movie = normalizeTmdbMovie(raw);
    const db = typeof pool.connect === 'function' ? await pool.connect() : pool;

    try {
      await db.query('BEGIN');
      await db.query(
        `INSERT INTO provider_registry
          (provider_name, data_source, is_demo, display_name, capabilities,
           ttl_minutes, is_enabled, attribution_text, attribution_url)
         VALUES ($1, 'provider', FALSE, 'The Movie Database', $2::jsonb,
                 1440, TRUE, $3, $4)
         ON CONFLICT (provider_name) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           capabilities = EXCLUDED.capabilities,
           is_enabled = TRUE,
           attribution_text = EXCLUDED.attribution_text,
           attribution_url = EXCLUDED.attribution_url`,
        [TMDB_PROVIDER_NAME, JSON.stringify({ movieMetadata: true, showtimes: false }), TMDB_ATTRIBUTION_TEXT, TMDB_ATTRIBUTION_URL]
      );
      const result = await db.query(
        `INSERT INTO provider_movie_metadata
          (provider_name, external_id, title, overview, release_date,
           original_language, genres, poster_path, backdrop_path,
           attribution_text, attribution_url, fetched_at, raw_format)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8, $9, $10, $11, NOW(), $12::jsonb)
         ON CONFLICT (provider_name, external_id) DO UPDATE SET
           title = EXCLUDED.title,
           overview = EXCLUDED.overview,
           release_date = EXCLUDED.release_date,
           original_language = EXCLUDED.original_language,
           genres = EXCLUDED.genres,
           poster_path = EXCLUDED.poster_path,
           backdrop_path = EXCLUDED.backdrop_path,
           attribution_text = EXCLUDED.attribution_text,
           attribution_url = EXCLUDED.attribution_url,
           fetched_at = NOW(),
           raw_format = EXCLUDED.raw_format,
           updated_at = NOW()
         RETURNING id, provider_name, external_id, title, fetched_at`,
        [
          TMDB_PROVIDER_NAME, movie.externalId, movie.title, movie.overview,
          movie.releaseDate, movie.originalLanguage, JSON.stringify(movie.genres),
          movie.posterPath, movie.backdropPath, TMDB_ATTRIBUTION_TEXT,
          TMDB_ATTRIBUTION_URL, JSON.stringify({ source: 'tmdb', externalId: movie.externalId }),
        ]
      );
      await db.query('COMMIT');
      return { ...result.rows[0], isDemo: false, metadataOnly: true };
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { /* preserve original error */ }
      throw error;
    } finally {
      if (db !== pool) db.release();
    }
  }

  return Object.freeze({ syncMovie });
}
