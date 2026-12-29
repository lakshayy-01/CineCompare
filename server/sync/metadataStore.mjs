import {
  sanitizeErrorMessage,
  validateMetadataConnector,
  VERIFIED_IN_CBFC_LABELS,
} from './contracts.mjs';
import { isValidIsoDateKey } from './normalizer.mjs';

/**
 * Validates a normalized provider movie record before any PostgreSQL write.
 * Allows NULL durationMinutes and NULL certification for provider rows
 * (Migration 004) while strictly rejecting invalid non-null values or
 * non-provider records. Never fabricates missing metadata.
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
 * PostgreSQL store strictly scoped to data_source='provider' metadata records.
 * - NEVER modifies or overwrites data_source='demo' records.
 * - NEVER deletes existing valid metadata when a refresh fails or returns fewer items.
 * - NEVER fabricates missing runtime/certification/tagline/director/cast values.
 * - Uses COALESCE / non-empty checks on upsert so list-only refreshes never wipe
 *   previously populated detail-enriched fields.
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

    async upsertMovies({ providerName, movies, fetchedAt }) {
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

          const durationMinutes =
            movie.durationMinutes === undefined ? null : movie.durationMinutes;
          const certification =
            movie.certification === undefined ? null : movie.certification;
          const genres = Array.isArray(movie.genres) ? movie.genres : [];
          const languages = Array.isArray(movie.languages) ? movie.languages : [];
          const castNames = Array.isArray(movie.cast) ? movie.cast : [];

          const res = await client.query(
            `INSERT INTO movies (
               movie_key, slug, title, tagline, synopsis, genres, languages, primary_language,
               rating, certification, duration_minutes, release_date, release_status,
               poster_url, backdrop_url, director, cast_names, seed_base_price_paise,
               data_source, is_demo, provider_name, last_synced_at
             )
             VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8,
               $9, $10, $11, $12::date, $13,
               $14, $15, $16, $17, NULL,
               'provider', FALSE, $18, $19::timestamptz
             )
             ON CONFLICT (movie_key, data_source) DO UPDATE SET
               slug = EXCLUDED.slug,
               title = EXCLUDED.title,
               tagline = COALESCE(NULLIF(EXCLUDED.tagline, ''), movies.tagline),
               synopsis = COALESCE(NULLIF(EXCLUDED.synopsis, ''), movies.synopsis),
               genres = CASE WHEN cardinality(EXCLUDED.genres) > 0 THEN EXCLUDED.genres ELSE movies.genres END,
               languages = CASE WHEN cardinality(EXCLUDED.languages) > 0 THEN EXCLUDED.languages ELSE movies.languages END,
               primary_language = COALESCE(NULLIF(EXCLUDED.primary_language, 'Unknown'), movies.primary_language),
               rating = COALESCE(EXCLUDED.rating, movies.rating),
               certification = COALESCE(EXCLUDED.certification, movies.certification),
               duration_minutes = COALESCE(EXCLUDED.duration_minutes, movies.duration_minutes),
               release_date = EXCLUDED.release_date,
               release_status = EXCLUDED.release_status,
               poster_url = COALESCE(EXCLUDED.poster_url, movies.poster_url),
               backdrop_url = COALESCE(EXCLUDED.backdrop_url, movies.backdrop_url),
               director = COALESCE(NULLIF(EXCLUDED.director, ''), movies.director),
               cast_names = CASE WHEN cardinality(EXCLUDED.cast_names) > 0 THEN EXCLUDED.cast_names ELSE movies.cast_names END,
               last_synced_at = EXCLUDED.last_synced_at
             RETURNING id`,
            [
              movie.movieKey,
              movie.slug,
              movie.title,
              movie.tagline ?? '',
              movie.overview ?? '',
              genres,
              languages,
              movie.primaryLanguage ?? 'Unknown',
              movie.rating ?? null,
              certification,
              durationMinutes,
              movie.releaseDate,
              movie.releaseStatus,
              movie.posterUrl ?? null,
              movie.backdropUrl ?? null,
              movie.director ?? '',
              castNames,
              providerName,
              fetchedAt,
            ]
          );

          await client.query(
            `INSERT INTO provider_external_ids (
               provider_name, data_source, entity_type, internal_id, external_id,
               external_slug, match_method, is_active, last_seen_at
             )
             VALUES ($1, 'provider', 'movie', $2, $3, $4, 'exact', TRUE, NOW())
             ON CONFLICT (provider_name, data_source, entity_type, external_id) DO UPDATE SET
               internal_id = EXCLUDED.internal_id,
               external_slug = EXCLUDED.external_slug,
               is_active = TRUE,
               last_seen_at = NOW()`,
            [providerName, res.rows[0].id, movie.externalId, movie.slug]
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
 * Runs a validated metadata-only provider sync safely against a provider-scoped store.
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
