function escapeLikePattern(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Human-reviewed TMDB metadata to provider-canonical movie mapping.
 * No title similarity or automatic matching is performed.
 */
export function createTmdbMovieMatchReview({ pool } = {}) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool with connect() is required.');
  }

  async function listPending({ limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('limit must be an integer between 1 and 100.');
    }
    const result = await pool.query(
      `SELECT metadata.provider_name, metadata.external_id, metadata.title,
              metadata.release_date, metadata.original_language, metadata.overview,
              metadata.genres, metadata.poster_path, metadata.backdrop_path,
              metadata.attribution_text, metadata.attribution_url, metadata.fetched_at,
              metadata.raw_format,
              review.review_status, review.review_note, review.reviewed_at
         FROM provider_movie_metadata AS metadata
         LEFT JOIN provider_movie_match_reviews AS review
           ON review.provider_name = metadata.provider_name
          AND review.external_id = metadata.external_id
        WHERE review.review_status IS NULL OR review.review_status = 'rejected'
        ORDER BY metadata.fetched_at DESC, metadata.title ASC
        LIMIT $1`,
      [limit]
    );
    return result.rows;
  }

  async function listCanonicalProviderMovies({ query = '', limit = 25 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new RangeError('limit must be an integer between 1 and 50.');
    }
    if (typeof query !== 'string') {
      throw new TypeError('query must be a string.');
    }
    const trimmed = query.trim();
    if (trimmed.length > 100) {
      throw new RangeError('query must be at most 100 characters.');
    }

    // Strictly provider-sourced canonical movies only — demo rows can never appear as match targets.
    if (trimmed) {
      const pattern = `%${escapeLikePattern(trimmed)}%`;
      const result = await pool.query(
        `SELECT id, movie_key, slug, title, release_date, primary_language,
                certification, duration_minutes, release_status, provider_name
           FROM movies
          WHERE data_source = 'provider'
            AND is_demo = FALSE
            AND (
              title ILIKE $1 ESCAPE '\\'
              OR slug ILIKE $1 ESCAPE '\\'
              OR movie_key ILIKE $1 ESCAPE '\\'
            )
          ORDER BY release_date DESC NULLS LAST, title ASC
          LIMIT $2`,
        [pattern, limit]
      );
      return result.rows;
    }

    const result = await pool.query(
      `SELECT id, movie_key, slug, title, release_date, primary_language,
              certification, duration_minutes, release_status, provider_name
         FROM movies
        WHERE data_source = 'provider'
          AND is_demo = FALSE
        ORDER BY release_date DESC NULLS LAST, title ASC
        LIMIT $1`,
      [limit]
    );
    return result.rows;
  }

  async function listReviews({ status = 'all', limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('limit must be an integer between 1 and 100.');
    }
    if (!['all', 'approved', 'rejected'].includes(status)) {
      throw new TypeError('status must be all, approved, or rejected.');
    }

    const params = [];
    let whereClause = '';
    if (status !== 'all') {
      params.push(status);
      whereClause = 'WHERE review.review_status = $1';
    }
    params.push(limit);

    const result = await pool.query(
      `SELECT review.provider_name, review.external_id,
              review.canonical_movie_id, review.review_status,
              review.review_note, review.reviewed_at,
              metadata.title AS metadata_title,
              metadata.release_date AS metadata_release_date,
              metadata.original_language AS metadata_original_language,
              canonical.movie_key AS canonical_movie_key,
              canonical.slug AS canonical_slug,
              canonical.title AS canonical_title
         FROM provider_movie_match_reviews AS review
         JOIN provider_movie_metadata AS metadata
           ON metadata.provider_name = review.provider_name
          AND metadata.external_id = review.external_id
         LEFT JOIN movies AS canonical
           ON canonical.id = review.canonical_movie_id
          AND canonical.data_source = 'provider'
          AND canonical.is_demo = FALSE
        ${whereClause}
        ORDER BY review.reviewed_at DESC, metadata.title ASC
        LIMIT $${params.length}`,
      params
    );
    return result.rows;
  }

  async function reviewMovie({
    providerName = 'tmdb',
    externalId,
    decision,
    canonicalMovieId = null,
    reviewNote = null,
    reviewedByUserId = null,
    actor = null,
    auditLog = null,
    requestIpHash = null,
  } = {}) {
    if (typeof providerName !== 'string' || !providerName.trim()) {
      throw new TypeError('providerName is required.');
    }
    if (typeof externalId !== 'string' || !/^\d+$/.test(externalId)) {
      throw new TypeError('externalId must be a numeric provider ID string.');
    }
    if (!['approve', 'reject'].includes(decision)) {
      throw new TypeError('decision must be approve or reject.');
    }
    if (decision === 'approve' &&
        (typeof canonicalMovieId !== 'string' || !canonicalMovieId.trim())) {
      throw new TypeError('canonicalMovieId is required to approve a match.');
    }
    if (decision === 'reject' && canonicalMovieId !== null) {
      throw new TypeError('Rejected matches cannot include a canonicalMovieId.');
    }
    if (reviewNote !== null &&
        (typeof reviewNote !== 'string' || reviewNote.length > 500)) {
      throw new TypeError('reviewNote must be null or a string up to 500 characters.');
    }

    const cleanProvider = providerName.trim();
    const effectiveReviewerId = reviewedByUserId ?? actor?.id ?? null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const metadata = await client.query(
        `SELECT provider_name, external_id
           FROM provider_movie_metadata
          WHERE provider_name = $1 AND external_id = $2
          FOR UPDATE`,
        [cleanProvider, externalId]
      );
      if (!metadata.rows.length) throw new Error('Provider movie metadata was not found.');

      let previousState = null;
      if (auditLog && typeof auditLog.recordEvent === 'function') {
        const existingReview = await client.query(
          `SELECT canonical_movie_id, review_status, review_note, reviewed_by_user_id, reviewed_at
             FROM provider_movie_match_reviews
            WHERE provider_name = $1 AND external_id = $2
            FOR UPDATE`,
          [cleanProvider, externalId]
        );
        if (existingReview.rows[0]) {
          previousState = {
            reviewStatus: existingReview.rows[0].review_status,
            canonicalMovieId: existingReview.rows[0].canonical_movie_id ?? null,
            reviewNote: existingReview.rows[0].review_note ?? null,
            reviewedByUserId: existingReview.rows[0].reviewed_by_user_id ?? null,
          };
        }
      }

      if (decision === 'approve') {
        const canonical = await client.query(
          `SELECT id FROM movies
            WHERE id = $1 AND data_source = 'provider' AND is_demo = FALSE`,
          [canonicalMovieId]
        );
        if (!canonical.rows.length) {
          throw new Error('Canonical target must be an existing provider-sourced movie.');
        }
      }

      const status = decision === 'approve' ? 'approved' : 'rejected';
      const targetCanonicalId = decision === 'approve' ? canonicalMovieId : null;
      const saved = await client.query(
        effectiveReviewerId
          ? `INSERT INTO provider_movie_match_reviews
               (provider_name, external_id, canonical_movie_id,
                canonical_movie_data_source, review_status, review_note,
                reviewed_by_user_id, reviewed_at)
             VALUES ($1, $2, $3, 'provider', $4, $5, $6, NOW())
             ON CONFLICT (provider_name, external_id) DO UPDATE SET
               canonical_movie_id = EXCLUDED.canonical_movie_id,
               review_status = EXCLUDED.review_status,
               review_note = EXCLUDED.review_note,
               reviewed_by_user_id = EXCLUDED.reviewed_by_user_id,
               reviewed_at = NOW(),
               updated_at = NOW()
             RETURNING provider_name, external_id, canonical_movie_id,
                       review_status, review_note, reviewed_by_user_id, reviewed_at`
          : `INSERT INTO provider_movie_match_reviews
               (provider_name, external_id, canonical_movie_id,
                canonical_movie_data_source, review_status, review_note, reviewed_at)
             VALUES ($1, $2, $3, 'provider', $4, $5, NOW())
             ON CONFLICT (provider_name, external_id) DO UPDATE SET
               canonical_movie_id = EXCLUDED.canonical_movie_id,
               review_status = EXCLUDED.review_status,
               review_note = EXCLUDED.review_note,
               reviewed_at = NOW(),
               updated_at = NOW()
             RETURNING provider_name, external_id, canonical_movie_id,
                       review_status, review_note, reviewed_at`,
        effectiveReviewerId
          ? [cleanProvider, externalId, targetCanonicalId, status, reviewNote, effectiveReviewerId]
          : [cleanProvider, externalId, targetCanonicalId, status, reviewNote]
      );

      if (auditLog && typeof auditLog.recordEvent === 'function') {
        await auditLog.recordEvent({
          client,
          actor: actor ?? { id: effectiveReviewerId, email: 'unknown', role: 'reviewer' },
          action: decision === 'approve' ? 'review.approved' : 'review.rejected',
          targetType: 'provider_movie_metadata',
          targetId: `${cleanProvider}:${externalId}`,
          previousState,
          newState: {
            reviewStatus: status,
            canonicalMovieId: targetCanonicalId,
            reviewNote: reviewNote ?? null,
            reviewedByUserId: effectiveReviewerId,
          },
          requestIpHash,
          metadata: { providerName: cleanProvider, externalId },
        });
      }

      await client.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ listPending, listCanonicalProviderMovies, listReviews, reviewMovie });
}
