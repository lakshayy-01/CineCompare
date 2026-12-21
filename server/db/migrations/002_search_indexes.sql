-- CineCompare PostgreSQL 16+ Schema — Migration 002 (Optional Trigram Search)
-- Separated from 001 so restricted environments lacking CREATE EXTENSION privileges
-- can skip cleanly if needed. When available, accelerates case-insensitive ILIKE search.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_movies_title_trgm
  ON movies USING GIN (lower(title) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_cinemas_name_trgm
  ON cinemas USING GIN (lower(name) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_cinemas_area_trgm
  ON cinemas USING GIN (lower(area) gin_trgm_ops);
