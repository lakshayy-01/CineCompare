-- Phase 6D.3: isolated third-party movie metadata.
-- This table deliberately does not create/update canonical movies or cinema availability.
CREATE TABLE IF NOT EXISTS provider_movie_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL REFERENCES provider_registry(provider_name),
  external_id TEXT NOT NULL CHECK (char_length(trim(external_id)) > 0),
  title TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
  overview TEXT NULL,
  release_date DATE NULL,
  original_language TEXT NULL,
  genres JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(genres) = 'array'),
  poster_path TEXT NULL,
  backdrop_path TEXT NULL,
  attribution_text TEXT NOT NULL,
  attribution_url TEXT NOT NULL CHECK (attribution_url ~ '^https://'),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_format JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(raw_format) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_movie_metadata_provider_external_uq UNIQUE (provider_name, external_id)
);
CREATE INDEX IF NOT EXISTS idx_provider_movie_metadata_title
  ON provider_movie_metadata (lower(title));
CREATE INDEX IF NOT EXISTS idx_provider_movie_metadata_release_date
  ON provider_movie_metadata (release_date);
