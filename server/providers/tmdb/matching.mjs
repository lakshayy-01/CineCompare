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
              metadata.release_date, metadata.original_language,
              review.review_status, review.review_note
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

  async function reviewMovie({
    providerName = 'tmdb',
    externalId,
    decision,
    canonicalMovieId = null,
    reviewNote = null,
  } = {}) {
    if (typeof providerName !== 'string' || !providerName.trim()) {
      throw new TypeError('providerName is required.');
    }
    if (typeof externalId !== 'string' || !/^\\d+$/.test(externalId)) {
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

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const metadata = await client.query(
        `SELECT provider_name, external_id
           FROM provider_movie_metadata
          WHERE provider_name = $1 AND external_id = $2
          FOR UPDATE`,
        [providerName.trim(), externalId]
      );
      if (!metadata.rows.length) throw new Error('Provider movie metadata was not found.');

      if (decision === 'approve') {
        const canonical = await client.query(
          `SELECT id FROM movies
            WHERE id = $1 AND data_source = 'provider'`,
          [canonicalMovieId]
        );
        if (!canonical.rows.length) {
          throw new Error('Canonical target must be an existing provider-sourced movie.');
        }
      }

      const status = decision === 'approve' ? 'approved' : 'rejected';
      const saved = await client.query(
        `INSERT INTO provider_movie_match_reviews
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
        [providerName.trim(), externalId, decision === 'approve' ? canonicalMovieId : null, status, reviewNote]
      );
      await client.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ listPending, reviewMovie });
}
