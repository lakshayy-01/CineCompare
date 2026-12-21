-- CineCompare PostgreSQL 16+ Schema — Migration 003 (Phase 6D.1 Provider Readiness)
-- Non-destructive evolution preserving all Phase 6C tables, UUID PKs, composite FKs,
-- and existing demo rows/pricing invariants:
--   1. Adds provider_registry (capabilities, TTL, attribution, enablement, backoff state).
--   2. Extends provider_external_ids with match_method and is_active.
--   3. Extends sync_runs with cursor_state, lock_owner, and lease_expires_at.
--   4. Enables multiple authorized providers to coexist for the exact same screening
--      by scoping showtimes unique constraints to include provider_name.
--   5. Adds honest pricing_completeness ('full' | 'base_only' | 'none') with nullable
--      fee/tax/final columns when missing — NEVER coercing missing fees or taxes to 0.
--   6. Demo rows remain strictly required to have pricing_completeness = 'full'.
--   7. Adds booking_url (HTTPS only), raw_format, fee_source_note, currency,
--      last_seen_at, and schedule_status for expiry/removal tracking.

-- 1. Provider Registry
CREATE TABLE IF NOT EXISTS provider_registry (
  provider_name TEXT PRIMARY KEY CHECK (char_length(trim(provider_name)) > 0),
  data_source TEXT NOT NULL CHECK (data_source IN ('demo', 'provider')),
  is_demo BOOLEAN NOT NULL,
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) > 0),
  capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  ttl_minutes INTEGER NOT NULL DEFAULT 60 CHECK (ttl_minutes > 0),
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  attribution_text TEXT NULL,
  attribution_url TEXT NULL CHECK (attribution_url IS NULL OR attribution_url ~ '^https://'),
  last_attempt_at TIMESTAMPTZ NULL,
  last_success_at TIMESTAMPTZ NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  backoff_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT provider_registry_source_matches_is_demo CHECK ((data_source = 'demo') = is_demo),
  CONSTRAINT provider_registry_name_source_uq UNIQUE (provider_name, data_source)
);

CREATE INDEX IF NOT EXISTS idx_provider_registry_source_enabled
  ON provider_registry (data_source, is_enabled);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_provider_registry_updated_at'
  ) THEN
    CREATE TRIGGER trg_provider_registry_updated_at
      BEFORE UPDATE ON provider_registry
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;

-- 2. Extend provider_external_ids with match metadata & soft deactivation
ALTER TABLE provider_external_ids
  ADD COLUMN IF NOT EXISTS match_method TEXT NOT NULL DEFAULT 'exact'
    CHECK (match_method IN ('exact', 'alias', 'manual')),
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_provider_ext_ids_active_lookup
  ON provider_external_ids (provider_name, data_source, entity_type, is_active, external_id);

-- 3. Extend sync_runs with cursor checkpoints & lease locking metadata
ALTER TABLE sync_runs
  ADD COLUMN IF NOT EXISTS cursor_state JSONB NULL,
  ADD COLUMN IF NOT EXISTS lock_owner TEXT NULL,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_sync_runs_active_lock
  ON sync_runs (provider_name, data_source, lease_expires_at)
  WHERE status = 'running';

-- 4. Non-destructively evolve showtimes for multi-provider pricing completeness & expiry
ALTER TABLE showtimes
  ADD COLUMN IF NOT EXISTS pricing_completeness TEXT NOT NULL DEFAULT 'full'
    CHECK (pricing_completeness IN ('full', 'base_only', 'none')),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR'
    CHECK (currency ~ '^[A-Z]{3}$'),
  ADD COLUMN IF NOT EXISTS booking_url TEXT NULL
    CHECK (booking_url IS NULL OR booking_url ~ '^https://'),
  ADD COLUMN IF NOT EXISTS fee_source_note TEXT NULL,
  ADD COLUMN IF NOT EXISTS raw_format TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS schedule_status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (schedule_status IN ('scheduled', 'cancelled', 'expired', 'removed_from_feed'));

-- Drop old single-provider constraints safely before replacing with multi-provider equivalents
ALTER TABLE showtimes
  DROP CONSTRAINT IF EXISTS showtimes_final_sum_chk,
  DROP CONSTRAINT IF EXISTS showtimes_slot_key_source_uq,
  DROP CONSTRAINT IF EXISTS showtimes_natural_slot_uq;

-- Allow NULL monetary values ONLY when pricing_completeness is 'base_only' or 'none'
-- (enforced by showtimes_pricing_completeness_chk below — NEVER fake missing fees as 0).
ALTER TABLE showtimes
  ALTER COLUMN base_price_paise DROP NOT NULL,
  ALTER COLUMN convenience_fee_paise DROP NOT NULL,
  ALTER COLUMN tax_paise DROP NOT NULL,
  ALTER COLUMN final_payable_paise DROP NOT NULL;

ALTER TABLE showtimes
  DROP CONSTRAINT IF EXISTS showtimes_pricing_completeness_chk,
  DROP CONSTRAINT IF EXISTS showtimes_demo_requires_full_pricing_chk,
  DROP CONSTRAINT IF EXISTS showtimes_slot_key_provider_source_uq,
  DROP CONSTRAINT IF EXISTS showtimes_natural_slot_provider_uq;

ALTER TABLE showtimes
  ADD CONSTRAINT showtimes_pricing_completeness_chk CHECK (
    (
      pricing_completeness = 'full'
      AND base_price_paise IS NOT NULL AND base_price_paise >= 0
      AND convenience_fee_paise IS NOT NULL AND convenience_fee_paise >= 0
      AND tax_paise IS NOT NULL AND tax_paise >= 0
      AND final_payable_paise IS NOT NULL
      AND final_payable_paise = base_price_paise + convenience_fee_paise + tax_paise
    )
    OR (
      pricing_completeness = 'base_only'
      AND base_price_paise IS NOT NULL AND base_price_paise >= 0
      AND convenience_fee_paise IS NULL
      AND tax_paise IS NULL
      AND final_payable_paise IS NULL
    )
    OR (
      pricing_completeness = 'none'
      AND base_price_paise IS NULL
      AND convenience_fee_paise IS NULL
      AND tax_paise IS NULL
      AND final_payable_paise IS NULL
    )
  ),
  ADD CONSTRAINT showtimes_demo_requires_full_pricing_chk CHECK (
    data_source <> 'demo' OR pricing_completeness = 'full'
  ),
  ADD CONSTRAINT showtimes_slot_key_provider_source_uq
    UNIQUE (slot_key, provider_name, data_source),
  ADD CONSTRAINT showtimes_natural_slot_provider_uq
    UNIQUE (cinema_id, movie_id, show_date, starts_at, language, format, seat_tier, provider_name, data_source);

-- Keep showtimes backfilled consistently for existing demo rows
UPDATE showtimes
SET last_seen_at = COALESCE(last_seen_at, fetched_at, created_at)
WHERE last_seen_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_showtimes_expiry_lookup
  ON showtimes (data_source, show_date, is_active, schedule_status);

CREATE INDEX IF NOT EXISTS idx_showtimes_provider_lookup
  ON showtimes (provider_name, data_source, show_date, is_active);
