-- Phase 6D.4: explicit human-reviewed TMDB-to-canonical movie mapping.
-- Metadata is never auto-matched and demo movies can never be selected as targets.
CREATE TABLE IF NOT EXISTS provider_movie_match_reviews (
  provider_name TEXT NOT NULL,
  external_id TEXT NOT NULL,
  canonical_movie_id UUID NULL,
  canonical_movie_data_source TEXT NOT NULL DEFAULT 'provider'
    CHECK (canonical_movie_data_source = 'provider'),
  review_status TEXT NOT NULL CHECK (review_status IN ('approved', 'rejected')),
  review_note TEXT NULL CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_movie_match_reviews_pk PRIMARY KEY (provider_name, external_id),
  CONSTRAINT provider_movie_match_metadata_fk
    FOREIGN KEY (provider_name, external_id)
    REFERENCES provider_movie_metadata (provider_name, external_id) ON DELETE CASCADE,
  CONSTRAINT provider_movie_match_canonical_fk
    FOREIGN KEY (canonical_movie_id, canonical_movie_data_source)
    REFERENCES movies (id, data_source) ON DELETE RESTRICT,
  CONSTRAINT provider_movie_match_status_target_chk CHECK (
    (review_status = 'approved' AND canonical_movie_id IS NOT NULL)
    OR (review_status = 'rejected' AND canonical_movie_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_provider_movie_match_reviews_status
  ON provider_movie_match_reviews (review_status, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_movie_match_reviews_canonical
  ON provider_movie_match_reviews (canonical_movie_id)
  WHERE canonical_movie_id IS NOT NULL;
