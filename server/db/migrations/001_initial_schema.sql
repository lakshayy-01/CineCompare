-- CineCompare PostgreSQL 16+ Schema — Migration 001
-- Design guarantees:
--   1. Surrogate UUID primary keys + source-scoped natural keys so demo and
--      future authorized provider datasets can coexist with zero ID collisions.
--   2. Engine-enforced composite foreign keys guarantee:
--        - localities.data_source === cities.data_source
--        - cinemas.locality_id belongs to the exact same (city_id, data_source)
--        - showtimes.city_id === cinemas.city_id across the exact same data_source
--        - showtimes.movie_id and sync_run_id share the exact same data_source
--   3. All monetary columns stored as integer paise (1 INR = 100 paise) with
--      CHECK (final_payable_paise = base_price_paise + convenience_fee_paise + tax_paise).
--   4. PostgreSQL 15+ column-list ON DELETE SET NULL (<col>) preserves NOT NULL
--      composite key columns (city_id, data_source).
--   5. Zero user/auth/payment/booking tables.

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. Cities
CREATE TABLE cities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_key TEXT NOT NULL CHECK (char_length(trim(city_key)) > 0),
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  state TEXT NOT NULL CHECK (char_length(trim(state)) > 0),
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  aliases TEXT[] NOT NULL DEFAULT '{}',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT cities_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT cities_city_key_source_uq UNIQUE (city_key, data_source),
  CONSTRAINT cities_id_source_uq UNIQUE (id, data_source)
);

CREATE INDEX idx_cities_aliases_gin ON cities USING GIN (aliases);
CREATE INDEX idx_cities_source_active_name ON cities (data_source, is_active, name);

CREATE TRIGGER trg_cities_updated_at
  BEFORE UPDATE ON cities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Localities
CREATE TABLE localities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id UUID NOT NULL,
  slug TEXT NOT NULL CHECK (char_length(trim(slug)) > 0),
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  is_popular BOOLEAN NOT NULL DEFAULT TRUE,
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT localities_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT localities_city_fk
    FOREIGN KEY (city_id, data_source) REFERENCES cities(id, data_source) ON DELETE CASCADE,
  CONSTRAINT localities_city_slug_source_uq UNIQUE (city_id, slug, data_source),
  CONSTRAINT localities_id_city_source_uq UNIQUE (id, city_id, data_source)
);

CREATE INDEX idx_localities_city_source_popular ON localities (city_id, data_source, is_popular, name);

CREATE TRIGGER trg_localities_updated_at
  BEFORE UPDATE ON localities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Movies
CREATE TABLE movies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  movie_key TEXT NOT NULL CHECK (char_length(trim(movie_key)) > 0),
  slug TEXT NOT NULL CHECK (char_length(trim(slug)) > 0),
  title TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
  tagline TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  genres TEXT[] NOT NULL DEFAULT '{}',
  languages TEXT[] NOT NULL DEFAULT '{}',
  primary_language TEXT NOT NULL CHECK (char_length(trim(primary_language)) > 0),
  formats TEXT[] NOT NULL DEFAULT '{}',
  rating NUMERIC(3, 1) NULL CHECK (rating IS NULL OR rating BETWEEN 0 AND 10),
  certification TEXT NOT NULL CHECK (certification IN ('U', 'UA 13+', 'UA 16+', 'A')),
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  release_date DATE NOT NULL,
  release_status TEXT NOT NULL CHECK (release_status IN ('now_showing', 'coming_soon')),
  poster_url TEXT NULL,
  backdrop_url TEXT NULL,
  poster_theme JSONB NULL,
  hero_layout TEXT NULL CHECK (hero_layout IS NULL OR hero_layout IN ('widescreen', 'spotlight')),
  director TEXT NOT NULL DEFAULT '',
  cast_names TEXT[] NOT NULL DEFAULT '{}',
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  is_trending BOOLEAN NOT NULL DEFAULT FALSE,
  seed_base_price_paise INTEGER NULL CHECK (seed_base_price_paise IS NULL OR seed_base_price_paise >= 0),
  accent_color TEXT NOT NULL DEFAULT '#d4af5f',
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  last_synced_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT movies_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT movies_key_source_uq UNIQUE (movie_key, data_source),
  CONSTRAINT movies_slug_source_uq UNIQUE (slug, data_source),
  CONSTRAINT movies_id_source_uq UNIQUE (id, data_source)
);

CREATE INDEX idx_movies_source_status_release ON movies (data_source, release_status, release_date);
CREATE INDEX idx_movies_featured ON movies (data_source) WHERE is_featured = TRUE;
CREATE INDEX idx_movies_trending ON movies (data_source) WHERE is_trending = TRUE;
CREATE INDEX idx_movies_genres_gin ON movies USING GIN (genres);
CREATE INDEX idx_movies_languages_gin ON movies USING GIN (languages);
CREATE INDEX idx_movies_formats_gin ON movies USING GIN (formats);

CREATE TRIGGER trg_movies_updated_at
  BEFORE UPDATE ON movies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Movie-City Availability
CREATE TABLE movie_city_availability (
  movie_id UUID NOT NULL,
  city_id UUID NOT NULL,
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  first_show_date DATE NULL,
  last_show_date DATE NULL,

  CONSTRAINT movie_city_availability_pk PRIMARY KEY (movie_id, city_id, data_source),
  CONSTRAINT movie_city_availability_movie_fk
    FOREIGN KEY (movie_id, data_source) REFERENCES movies(id, data_source) ON DELETE CASCADE,
  CONSTRAINT movie_city_availability_city_fk
    FOREIGN KEY (city_id, data_source) REFERENCES cities(id, data_source) ON DELETE CASCADE
);

CREATE INDEX idx_mca_city_source_movie ON movie_city_availability (city_id, data_source, movie_id);

-- 5. Cinemas (dynamic distanceKm & startingTotalInr are computed at query time)
CREATE TABLE cinemas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cinema_key TEXT NOT NULL CHECK (char_length(trim(cinema_key)) > 0),
  city_id UUID NOT NULL,
  locality_id UUID NULL,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  brand TEXT NULL,
  is_brand_verified BOOLEAN NOT NULL DEFAULT FALSE,
  area TEXT NOT NULL CHECK (char_length(trim(area)) > 0),
  address TEXT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  formats TEXT[] NOT NULL DEFAULT '{}',
  amenities TEXT[] NOT NULL DEFAULT '{}',
  rating NUMERIC(2, 1) NULL CHECK (rating IS NULL OR rating BETWEEN 0 AND 5),
  base_fee_note TEXT NOT NULL DEFAULT '',
  avg_convenience_fee_paise INTEGER NULL CHECK (avg_convenience_fee_paise IS NULL OR avg_convenience_fee_paise >= 0),
  screen_count INTEGER NULL CHECK (screen_count IS NULL OR screen_count > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  last_synced_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT cinemas_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT cinemas_key_source_uq UNIQUE (cinema_key, data_source),
  CONSTRAINT cinemas_id_city_source_uq UNIQUE (id, city_id, data_source),
  CONSTRAINT cinemas_city_fk
    FOREIGN KEY (city_id, data_source) REFERENCES cities(id, data_source) ON DELETE RESTRICT,
  CONSTRAINT cinemas_locality_fk
    FOREIGN KEY (locality_id, city_id, data_source)
    REFERENCES localities(id, city_id, data_source)
    ON DELETE SET NULL (locality_id)
);

CREATE INDEX idx_cinemas_city_source_active ON cinemas (city_id, data_source, is_active);
CREATE INDEX idx_cinemas_locality_id ON cinemas (locality_id) WHERE locality_id IS NOT NULL;
CREATE INDEX idx_cinemas_formats_gin ON cinemas USING GIN (formats);

CREATE TRIGGER trg_cinemas_updated_at
  BEFORE UPDATE ON cinemas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. Sync Runs
CREATE TABLE sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  city_id UUID NULL,
  sync_scope TEXT NOT NULL CHECK (char_length(trim(sync_scope)) > 0),
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NULL,
  records_read INTEGER NOT NULL DEFAULT 0 CHECK (records_read >= 0),
  records_upserted INTEGER NOT NULL DEFAULT 0 CHECK (records_upserted >= 0),
  records_deactivated INTEGER NOT NULL DEFAULT 0 CHECK (records_deactivated >= 0),
  error_count INTEGER NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  error_summary JSONB NULL,

  CONSTRAINT sync_runs_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT sync_runs_id_source_uq UNIQUE (id, data_source),
  CONSTRAINT sync_runs_city_fk
    FOREIGN KEY (city_id, data_source)
    REFERENCES cities(id, data_source)
    ON DELETE SET NULL (city_id)
);

CREATE INDEX idx_sync_runs_provider_started ON sync_runs (provider_name, data_source, started_at DESC);
CREATE INDEX idx_sync_runs_status_started ON sync_runs (status, started_at DESC);

-- 7. Showtimes (all monetary columns stored in integer paise)
CREATE TABLE showtimes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_key TEXT NOT NULL CHECK (char_length(trim(slot_key)) > 0),
  movie_id UUID NOT NULL,
  cinema_id UUID NOT NULL,
  city_id UUID NOT NULL,
  show_date DATE NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  display_time TEXT NOT NULL CHECK (char_length(trim(display_time)) > 0),
  period TEXT NOT NULL CHECK (period IN ('Morning', 'Matinee', 'Evening', 'Night')),
  language TEXT NOT NULL CHECK (char_length(trim(language)) > 0),
  format TEXT NOT NULL CHECK (format IN ('2D', 'IMAX', 'Dolby Atmos', '4DX', 'Laser', 'Gold Class')),
  screen_label TEXT NULL,
  seat_tier TEXT NOT NULL CHECK (seat_tier IN ('Classic', 'Prime', 'Executive', 'Recliner')),
  base_price_paise INTEGER NOT NULL CHECK (base_price_paise >= 0),
  convenience_fee_paise INTEGER NOT NULL CHECK (convenience_fee_paise >= 0),
  tax_paise INTEGER NOT NULL CHECK (tax_paise >= 0),
  final_payable_paise INTEGER NOT NULL,
  availability TEXT NOT NULL CHECK (availability IN ('available', 'filling_fast', 'limited')),
  seats_note TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  sync_run_id UUID NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT showtimes_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT showtimes_final_sum_chk
    CHECK (final_payable_paise = base_price_paise + convenience_fee_paise + tax_paise),
  CONSTRAINT showtimes_slot_key_source_uq UNIQUE (slot_key, data_source),
  CONSTRAINT showtimes_natural_slot_uq
    UNIQUE (cinema_id, movie_id, show_date, starts_at, language, format, seat_tier, data_source),
  CONSTRAINT showtimes_movie_fk
    FOREIGN KEY (movie_id, data_source) REFERENCES movies(id, data_source) ON DELETE CASCADE,
  CONSTRAINT showtimes_cinema_city_fk
    FOREIGN KEY (cinema_id, city_id, data_source)
    REFERENCES cinemas(id, city_id, data_source)
    ON DELETE CASCADE,
  CONSTRAINT showtimes_sync_run_fk
    FOREIGN KEY (sync_run_id, data_source)
    REFERENCES sync_runs(id, data_source)
    ON DELETE SET NULL (sync_run_id)
);

CREATE INDEX idx_showtimes_city_date_price
  ON showtimes (city_id, show_date, data_source, is_active, final_payable_paise);
CREATE INDEX idx_showtimes_movie_city_date_lang_price
  ON showtimes (movie_id, city_id, show_date, language, data_source, is_active, final_payable_paise);
CREATE INDEX idx_showtimes_cinema_date_start
  ON showtimes (cinema_id, show_date, data_source, is_active, starts_at);
CREATE INDEX idx_showtimes_sync_run_id ON showtimes (sync_run_id) WHERE sync_run_id IS NOT NULL;

CREATE TRIGGER trg_showtimes_updated_at
  BEFORE UPDATE ON showtimes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 8. Provider External ID Mappings
-- Polymorphic internal_id references the internal UUID PK of the entity table
-- named by entity_type. Integrity is enforced inside transactional sync writes
-- and verified by automated orphan-ID checks in tests/db-schema-check.mjs.
CREATE TABLE provider_external_ids (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL CHECK (char_length(trim(provider_name)) > 0),
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('city', 'locality', 'movie', 'cinema', 'showtime')),
  internal_id UUID NOT NULL,
  external_id TEXT NOT NULL CHECK (char_length(trim(external_id)) > 0),
  external_slug TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT provider_ext_ids_external_uq
    UNIQUE (provider_name, data_source, entity_type, external_id),
  CONSTRAINT provider_ext_ids_internal_uq
    UNIQUE (provider_name, data_source, entity_type, internal_id)
);

CREATE INDEX idx_provider_ext_ids_lookup
  ON provider_external_ids (entity_type, data_source, internal_id);
