import {
  sanitizeBookingUrl,
  sanitizeErrorMessage,
  validateMetadataConnector,
  VERIFIED_IN_CBFC_LABELS,
} from './contracts.mjs';
import { isValidIsoDateKey } from './normalizer.mjs';

const SAFE_IMAGE_PATH_RE = /^\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i;
const DEFAULT_ATTRIBUTION_TEXT =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const DEFAULT_ATTRIBUTION_URL = 'https://www.themoviedb.org/';

/**
 * Extracts a safe relative TMDB image path (e.g. "/abc.jpg") from either a
 * direct path field or an HTTPS image URL without trusting arbitrary paths.
 */
function extractSafeImagePath(directPath, imageUrl) {
  if (typeof directPath === 'string' && SAFE_IMAGE_PATH_RE.test(directPath.trim())) {
    return directPath.trim();
  }
  if (typeof imageUrl === 'string' && imageUrl.trim()) {
    try {
      const parsed = new URL(imageUrl.trim());
      if (parsed.protocol === 'https:') {
        const match = parsed.pathname.match(/\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/i);
        if (match) return `/${match[1]}`;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Validates a normalized provider movie record before any PostgreSQL write.
 * Allows NULL durationMinutes and NULL certification while strictly rejecting
 * invalid non-null values or non-provider records. Never fabricates metadata.
 */
export function validateProviderMovieRecord(movie) {
  if (!movie || typeof movie !== 'object') {
    return { valid: false, reason: 'movie_must_be_object' };
  }
  if (movie.dataSource !== 'provider' || movie.isDemo !== false) {
    return { valid: false, reason: 'non_provider_scope_rejected' };
  }
  if (typeof movie.externalId !== 'string' || !movie.externalId.trim()) {
    return { valid: false, reason: 'missing_external_id' };
  }
  if (typeof movie.movieKey !== 'string' || !movie.movieKey.trim()) {
    return { valid: false, reason: 'missing_movie_key' };
  }
  if (typeof movie.slug !== 'string' || !movie.slug.trim()) {
    return { valid: false, reason: 'missing_slug' };
  }
  if (typeof movie.title !== 'string' || !movie.title.trim()) {
    return { valid: false, reason: 'missing_title' };
  }
  if (!isValidIsoDateKey(movie.releaseDate)) {
    return { valid: false, reason: 'invalid_release_date' };
  }
  if (movie.durationMinutes !== null && movie.durationMinutes !== undefined) {
    if (!Number.isInteger(movie.durationMinutes) || movie.durationMinutes <= 0) {
      return { valid: false, reason: 'invalid_duration_minutes' };
    }
  }
  if (movie.certification !== null && movie.certification !== undefined) {
    if (
      typeof movie.certification !== 'string' ||
      !VERIFIED_IN_CBFC_LABELS.has(movie.certification)
    ) {
      return { valid: false, reason: 'unverified_certification_label' };
    }
  }
  return { valid: true, reason: null };
}

/**
 * Builds the non-null raw_format metadata object preserving optional detail-enriched
 * fields without writing unreviewed records into canonical `movies`.
 * Only populated keys are included so merging with existing JSONB never wipes prior data.
 */
function buildRawFormatPatch(movie, providerName) {
  const patch = {
    source: providerName,
    externalId: movie.externalId,
    movieKey: movie.movieKey,
    slug: movie.slug,
    releaseStatus: movie.releaseStatus,
  };
  if (movie.primaryLanguage) patch.primaryLanguage = movie.primaryLanguage;
  if (Array.isArray(movie.languages) && movie.languages.length > 0) patch.languages = movie.languages;
  if (movie.rating !== null && movie.rating !== undefined) patch.rating = movie.rating;
  if (movie.certification !== null && movie.certification !== undefined) patch.certification = movie.certification;
  if (movie.durationMinutes !== null && movie.durationMinutes !== undefined) {
    patch.durationMinutes = movie.durationMinutes;
  }
  if (typeof movie.tagline === 'string' && movie.tagline.trim()) patch.tagline = movie.tagline.trim();
  if (typeof movie.director === 'string' && movie.director.trim()) patch.director = movie.director.trim();
  if (Array.isArray(movie.cast) && movie.cast.length > 0) patch.cast = movie.cast;
  if (movie.posterUrl) patch.posterUrl = movie.posterUrl;
  if (movie.backdropUrl) patch.backdropUrl = movie.backdropUrl;
  return patch;
}

/**
 * PostgreSQL store strictly targeting isolated `provider_movie_metadata` (Migration 004).
 *
 * Architecture guarantee (origin/main compatibility):
 * - NEVER inserts or updates canonical `movies` or `provider_external_ids`.
 * - NEVER bypasses manual review in `provider_movie_match_reviews`.
 * - NEVER modifies or overwrites `data_source = 'demo'` records.
 * - NEVER deletes existing valid metadata when a refresh fails or returns fewer items.
 * - NEVER fabricates missing runtime/certification/tagline/director/cast values.
 * - Uses COALESCE / non-empty checks / JSONB merge on upsert so list-only refreshes
 *   never wipe previously populated detail-enriched fields.
 */
export function createPostgresMetadataStore(pool) {
  return {
    async upsertProviderRegistry(connector) {
      await pool.query(
        `INSERT INTO provider_registry (
           provider_name, data_source, is_demo, display_name, capabilities,
           ttl_minutes, is_enabled, attribution_text, attribution_url, last_attempt_at
         )
         VALUES ($1, 'provider', FALSE, $2, $3::jsonb, $4, TRUE, $5, $6, NOW())
         ON CONFLICT (provider_name) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           capabilities = EXCLUDED.capabilities,
           ttl_minutes = EXCLUDED.ttl_minutes,
           attribution_text = EXCLUDED.attribution_text,
           attribution_url = EXCLUDED.attribution_url,
           last_attempt_at = NOW()`,
        [
          connector.providerName,
          connector.displayName,
          JSON.stringify(connector.capabilities),
          connector.ttlMinutes ?? 1440,
          connector.attributionText,
          connector.attributionUrl ?? null,
        ]
      );
    },

    async recordRunStart(providerName) {
      const res = await pool.query(
        `INSERT INTO sync_runs (provider_name, data_source, is_demo, sync_scope, status)
         VALUES ($1, 'provider', FALSE, 'metadata', 'running')
         RETURNING id`,
        [providerName]
      );
      return res.rows[0].id;
    },

    async upsertMovies({
      providerName,
      movies,
      fetchedAt,
      attributionText = DEFAULT_ATTRIBUTION_TEXT,
      attributionUrl = DEFAULT_ATTRIBUTION_URL,
    }) {
      const safeAttributionUrl = sanitizeBookingUrl(attributionUrl) ?? DEFAULT_ATTRIBUTION_URL;
      const safeAttributionText =
        typeof attributionText === 'string' && attributionText.trim()
          ? attributionText.trim()
          : DEFAULT_ATTRIBUTION_TEXT;

      const client = await pool.connect();
      let upserted = 0;
      const skippedIncomplete = [];
      const seenExternalIds = new Set();

      try {
        await client.query('BEGIN');

        for (const movie of movies) {
          if (movie?.dataSource !== 'provider' || movie?.isDemo !== false) {
            throw new Error(
              `Refusing to write non-provider metadata record into provider scope (${movie?.movieKey ?? 'unknown'}).`
            );
          }

          const check = validateProviderMovieRecord(movie);
          if (!check.valid) {
            skippedIncomplete.push({
              externalId: movie.externalId ?? null,
              movieKey: movie.movieKey ?? null,
              reason: check.reason,
            });
            continue;
          }

          // Deduplicate within the incoming batch
          if (seenExternalIds.has(movie.externalId)) {
            continue;
          }
          seenExternalIds.add(movie.externalId);

          const overview =
            typeof movie.overview === 'string' && movie.overview.trim()
              ? movie.overview.trim()
              : null;
          const originalLanguage =
            typeof movie.originalLanguage === 'string' &&
            /^[a-z]{2,3}$/i.test(movie.originalLanguage.trim())
              ? movie.originalLanguage.trim().toLowerCase()
              : null;
          const genres = Array.isArray(movie.genres) ? movie.genres : [];
          const posterPath = extractSafeImagePath(movie.posterPath, movie.posterUrl);
          const backdropPath = extractSafeImagePath(movie.backdropPath, movie.backdropUrl);
          const rawFormatPatch = buildRawFormatPatch(movie, providerName);

          await client.query(
            `INSERT INTO provider_movie_metadata (
               provider_name, external_id, title, overview, release_date,
               original_language, genres, poster_path, backdrop_path,
               attribution_text, attribution_url, fetched_at, raw_format
             )
             VALUES (
               $1, $2, $3, $4, $5::date,
               $6, $7::jsonb, $8, $9,
               $10, $11, $12::timestamptz, $13::jsonb
             )
             ON CONFLICT (provider_name, external_id) DO UPDATE SET
               title = EXCLUDED.title,
               overview = COALESCE(NULLIF(EXCLUDED.overview, ''), provider_movie_metadata.overview),
               release_date = COALESCE(EXCLUDED.release_date, provider_movie_metadata.release_date),
               original_language = COALESCE(EXCLUDED.original_language, provider_movie_metadata.original_language),
               genres = CASE
                 WHEN jsonb_array_length(EXCLUDED.genres) > 0 THEN EXCLUDED.genres
                 ELSE provider_movie_metadata.genres
               END,
               poster_path = COALESCE(EXCLUDED.poster_path, provider_movie_metadata.poster_path),
               backdrop_path = COALESCE(EXCLUDED.backdrop_path, provider_movie_metadata.backdrop_path),
               attribution_text = EXCLUDED.attribution_text,
               attribution_url = EXCLUDED.attribution_url,
               fetched_at = EXCLUDED.fetched_at,
               raw_format = provider_movie_metadata.raw_format || EXCLUDED.raw_format,
               updated_at = NOW()
             RETURNING id`,
            [
              providerName,
              movie.externalId,
              movie.title,
              overview,
              movie.releaseDate,
              originalLanguage,
              JSON.stringify(genres),
              posterPath,
              backdropPath,
              safeAttributionText,
              safeAttributionUrl,
              fetchedAt,
              JSON.stringify(rawFormatPatch),
            ]
          );

          upserted++;
        }

        await client.query('COMMIT');
        return { upserted, skippedIncomplete };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async recordRunFinish({ syncRunId, providerName, status, recordsRead, recordsUpserted, errorCount, errorSummary }) {
      await pool.query(
        `UPDATE sync_runs
         SET status = $2,
             finished_at = NOW(),
             records_read = $3,
             records_upserted = $4,
             error_count = $5,
             error_summary = $6::jsonb
         WHERE id = $1`,
        [
          syncRunId,
          status,
          recordsRead,
          recordsUpserted,
          errorCount,
          errorSummary ? JSON.stringify(errorSummary) : null,
        ]
      );
      // Only refresh last_success_at on clean success or when at least 1 record was persisted.
      if (status === 'succeeded' || (status === 'partial' && recordsUpserted > 0)) {
        await pool.query(
          `UPDATE provider_registry
           SET last_success_at = NOW(),
               consecutive_failures = 0,
               backoff_until = NULL
           WHERE provider_name = $1`,
          [providerName]
        );
      } else {
        await pool.query(
          `UPDATE provider_registry
           SET consecutive_failures = consecutive_failures + 1
           WHERE provider_name = $1`,
          [providerName]
        );
      }
    },
  };
}

/**
 * Runs a validated metadata-only provider sync safely against an isolated
 * provider metadata store (never mutates canonical `movies` or showtimes).
 */
export async function syncMetadataProvider({ connector, store, options = {} }) {
  validateMetadataConnector(connector);
  await store.upsertProviderRegistry(connector);
  const syncRunId = await store.recordRunStart(connector.providerName);

  try {
    const catalog = await connector.fetchMovieCatalog({ signal: options.signal });
    const persisted = await store.upsertMovies({
      providerName: connector.providerName,
      movies: catalog.movies,
      fetchedAt: catalog.fetchedAt,
      attributionText: catalog.attributionText ?? connector.attributionText,
      attributionUrl: catalog.attributionUrl ?? connector.attributionUrl,
    });
    const errorCount = catalog.invalidRecords?.length ?? 0;
    const skippedCount = persisted.skippedIncomplete?.length ?? 0;
    const status =
      errorCount === 0 && skippedCount === 0
        ? 'succeeded'
        : catalog.movies.length === 0 && errorCount > 0
          ? 'failed'
          : 'partial';

    await store.recordRunFinish({
      syncRunId,
      providerName: connector.providerName,
      status,
      recordsRead: catalog.movies.length + errorCount + (catalog.duplicatesSkipped ?? 0),
      recordsUpserted: persisted.upserted,
      errorCount,
      errorSummary:
        errorCount > 0 || skippedCount > 0
          ? {
              invalidCount: errorCount,
              skippedIncompleteCount: skippedCount,
              sampleInvalid: (catalog.invalidRecords ?? []).slice(0, 5),
            }
          : null,
    });

    return {
      status,
      syncRunId,
      providerName: connector.providerName,
      dataSource: 'provider',
      isDemo: false,
      targetTable: 'provider_movie_metadata',
      requiresManualReview: true,
      fetchedAt: catalog.fetchedAt,
      attributionText: catalog.attributionText,
      attributionUrl: catalog.attributionUrl,
      recordsRead: catalog.movies.length + errorCount + (catalog.duplicatesSkipped ?? 0),
      recordsUpserted: persisted.upserted,
      duplicatesSkipped: catalog.duplicatesSkipped ?? 0,
      invalidRecords: catalog.invalidRecords ?? [],
      skippedIncomplete: persisted.skippedIncomplete ?? [],
    };
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err?.message ?? 'Metadata sync error.');
    await store.recordRunFinish({
      syncRunId,
      providerName: connector.providerName,
      status: 'failed',
      recordsRead: 0,
      recordsUpserted: 0,
      errorCount: 1,
      errorSummary: { code: String(err?.code ?? err?.name ?? 'METADATA_ERROR'), message: safeMsg },
    });
    throw err;
  }
}
