-- CineCompare PostgreSQL 16+ Schema — Migration 006 (Provider Metadata Nullability)
-- Renumbered from 004 during Phase 6D.8 reconciliation to follow origin/main's
-- 004_provider_movie_metadata.sql and 005_provider_movie_match_reviews.sql.
-- Non-destructive evolution preserving all existing demo rows, constraints, and Phase 6C/6D
-- composite foreign keys (including 005's FK from provider_movie_match_reviews to movies):
--   1. Widens movies.certification allowlist to exact verified Indian CBFC labels:
--      'U', 'UA', 'U/A', 'UA 7+', 'UA 13+', 'UA 16+', 'A', 'S'
--      (no normalization or equivalence mapping between labels).
--   2. Allows movies.duration_minutes and movies.certification to be NULL ONLY when
--      data_source = 'provider' so missing third-party metadata is never fabricated.
--   3. Preserves strict NOT NULL guarantees on all data_source = 'demo' movie rows.
--   4. Applied exactly once via server/db/migrate.mjs (SHA-256 tracked in schema_migrations).

-- Dynamically drop any existing inline CHECK constraint on movies.certification
-- (PostgreSQL auto-names the inline constraint from Migration 001 as movies_certification_check,
--  but querying pg_constraint ensures safety even on restored/renamed schemas.)
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'movies'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'certification'
  LOOP
    EXECUTE format('ALTER TABLE movies DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE movies
  ALTER COLUMN duration_minutes DROP NOT NULL,
  ALTER COLUMN certification DROP NOT NULL;

ALTER TABLE movies
  DROP CONSTRAINT IF EXISTS movies_certification_chk,
  DROP CONSTRAINT IF EXISTS movies_demo_requires_runtime_cert_chk;

-- Inline CHECK (duration_minutes > 0) from Migration 001 already permits NULL in SQL
-- while rejecting <= 0.
ALTER TABLE movies
  ADD CONSTRAINT movies_certification_chk
    CHECK (
      certification IS NULL
      OR certification IN ('U', 'UA', 'U/A', 'UA 7+', 'UA 13+', 'UA 16+', 'A', 'S')
    ),
  ADD CONSTRAINT movies_demo_requires_runtime_cert_chk
    CHECK (
      data_source <> 'demo'
      OR (duration_minutes IS NOT NULL AND certification IS NOT NULL)
    );
