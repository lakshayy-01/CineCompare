-- CineCompare PostgreSQL 16+ Schema — Migration 009 (Phase 2: Cinema Partner Dashboard)
-- Non-destructive evolution supporting authorized cinema partners (initial pilot: Gurugram)
-- with strict backend ownership enforcement, staging/approval workflow, partner profile
-- overlay preserving external-provider provenance, and clean separation between demo,
-- partner, and external provider datasets.
--
-- Design guarantees:
--   1. Reuses existing admin_users, admin_sessions, and append-only admin_audit_logs.
--   2. Adds 'cinema_partner' role without altering viewer/reviewer/admin behavior.
--   3. Adds source_type ('demo' | 'partner' | 'external_provider') to cinemas and showtimes
--      while preserving data_source ('demo' | 'provider') and all composite foreign keys.
--   4. Enforces (source_type = 'partner') = (provider_name = 'cinema-partner') on showtimes.
--   5. cinema_partner_profiles stores approved partner profile overrides in a separate table
--      so approving partner edits NEVER overwrites cinemas.provider_name or external sync data.
--   6. cinema_partner_assignments links cinema_partner users ONLY to non-demo cinemas.
--   7. partner_submissions stages all partner edits until approved by a reviewer/admin:
--      - Partial unique index prevents duplicate pending submissions per cinema/type/slot.
--      - DB CHECK prevents self-approval and empty rejection reasons.
--   8. Zero consumer booking, seat-locking, payment, or ticket-issuance tables.

-- 1. Extend admin_users.role CHECK to include 'cinema_partner'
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
    WHERE c.conrelid = 'admin_users'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'role'
  LOOP
    EXECUTE format('ALTER TABLE admin_users DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE admin_users
  DROP CONSTRAINT IF EXISTS admin_users_role_chk,
  ADD CONSTRAINT admin_users_role_chk
    CHECK (role IN ('viewer', 'reviewer', 'admin', 'cinema_partner'));

-- 2. Extend admin_audit_logs actor_role and action allowlists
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
    WHERE c.conrelid = 'admin_audit_logs'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname IN ('actor_role', 'action')
  LOOP
    EXECUTE format('ALTER TABLE admin_audit_logs DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE admin_audit_logs
  DROP CONSTRAINT IF EXISTS admin_audit_logs_actor_role_chk,
  DROP CONSTRAINT IF EXISTS admin_audit_logs_action_chk,
  ADD CONSTRAINT admin_audit_logs_actor_role_chk
    CHECK (actor_role IN ('viewer', 'reviewer', 'admin', 'cinema_partner', 'anonymous', 'system')),
  ADD CONSTRAINT admin_audit_logs_action_chk
    CHECK (action IN (
      'auth.login_succeeded',
      'auth.login_failed',
      'auth.logout',
      'auth.session_revoked',
      'review.approved',
      'review.rejected',
      'user.created',
      'user.updated',
      'partner.created',
      'partner.updated',
      'partner.cinema_assigned',
      'partner.cinema_unassigned',
      'partner_submission.created',
      'partner_submission.updated',
      'partner_submission.approved',
      'partner_submission.rejected'
    ));

-- 3. Distinguish demo vs. partner vs. external_provider explicitly on cinemas & showtimes
ALTER TABLE cinemas
  ADD COLUMN IF NOT EXISTS source_type TEXT NULL,
  ADD COLUMN IF NOT EXISTS official_booking_url TEXT NULL;

UPDATE cinemas
SET source_type = CASE WHEN data_source = 'demo' THEN 'demo' ELSE 'external_provider' END
WHERE source_type IS NULL;

ALTER TABLE cinemas
  ALTER COLUMN source_type SET NOT NULL,
  ALTER COLUMN source_type SET DEFAULT 'external_provider',
  DROP CONSTRAINT IF EXISTS cinemas_source_type_chk,
  DROP CONSTRAINT IF EXISTS cinemas_official_booking_url_chk,
  ADD CONSTRAINT cinemas_source_type_chk
    CHECK (
      (data_source = 'demo' AND source_type = 'demo')
      OR (data_source = 'provider' AND source_type IN ('partner', 'external_provider'))
    ),
  ADD CONSTRAINT cinemas_official_booking_url_chk
    CHECK (official_booking_url IS NULL OR official_booking_url ~ '^https://');

CREATE INDEX IF NOT EXISTS idx_cinemas_source_type
  ON cinemas (data_source, source_type, city_id);

ALTER TABLE showtimes
  ADD COLUMN IF NOT EXISTS source_type TEXT NULL;

UPDATE showtimes
SET source_type = CASE WHEN data_source = 'demo' THEN 'demo' ELSE 'external_provider' END
WHERE source_type IS NULL;

ALTER TABLE showtimes
  ALTER COLUMN source_type SET NOT NULL,
  ALTER COLUMN source_type SET DEFAULT 'external_provider',
  DROP CONSTRAINT IF EXISTS showtimes_source_type_chk,
  DROP CONSTRAINT IF EXISTS showtimes_partner_provider_consistency_chk,
  ADD CONSTRAINT showtimes_source_type_chk
    CHECK (
      (data_source = 'demo' AND source_type = 'demo')
      OR (data_source = 'provider' AND source_type IN ('partner', 'external_provider'))
    ),
  ADD CONSTRAINT showtimes_partner_provider_consistency_chk
    CHECK ((source_type = 'partner') = (provider_name = 'cinema-partner'));

CREATE INDEX IF NOT EXISTS idx_showtimes_source_type_date
  ON showtimes (data_source, source_type, show_date, is_active);

-- 4. Register dedicated provider_registry entry for verified cinema partner submissions
INSERT INTO provider_registry (
  provider_name, data_source, is_demo, display_name, capabilities, ttl_minutes,
  is_enabled, attribution_text, attribution_url
)
VALUES (
  'cinema-partner',
  'provider',
  FALSE,
  'Verified Cinema Partner',
  '{"hasMetadata":false,"hasShowtimes":true,"hasBasePrice":true,"hasConvenienceFee":true,"hasTaxes":true,"hasDeepLink":true,"submissionWorkflow":"admin_approved"}'::jsonb,
  1440,
  TRUE,
  'Information submitted by the cinema partner and reviewed by CineCompare.',
  NULL
)
ON CONFLICT (provider_name) DO NOTHING;

-- 5. Partner profile overlay table (preserves external provider provenance on cinemas)
CREATE TABLE IF NOT EXISTS cinema_partner_profiles (
  cinema_id UUID NOT NULL,
  city_id UUID NOT NULL,
  data_source TEXT NOT NULL DEFAULT 'provider' CHECK (data_source = 'provider'),
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  brand TEXT NULL,
  area TEXT NOT NULL CHECK (char_length(trim(area)) > 0),
  address TEXT NULL,
  formats TEXT[] NOT NULL DEFAULT '{}',
  amenities TEXT[] NOT NULL DEFAULT '{}',
  screen_count INTEGER NULL CHECK (screen_count IS NULL OR screen_count > 0),
  base_fee_note TEXT NOT NULL DEFAULT '',
  official_booking_url TEXT NULL CHECK (official_booking_url IS NULL OR official_booking_url ~ '^https://'),
  source_type TEXT NOT NULL DEFAULT 'partner' CHECK (source_type = 'partner'),
  provider_name TEXT NOT NULL DEFAULT 'cinema-partner' CHECK (provider_name = 'cinema-partner'),
  approved_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT cinema_partner_profiles_pk PRIMARY KEY (cinema_id),
  CONSTRAINT cinema_partner_profiles_cinema_fk
    FOREIGN KEY (cinema_id, city_id, data_source)
    REFERENCES cinemas(id, city_id, data_source)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cinema_partner_profiles_city
  ON cinema_partner_profiles (city_id, data_source);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cinema_partner_profiles_updated_at'
  ) THEN
    CREATE TRIGGER trg_cinema_partner_profiles_updated_at
      BEFORE UPDATE ON cinema_partner_profiles
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;

-- 6. Partner-to-cinema assignments (strictly non-demo cinemas)
CREATE TABLE IF NOT EXISTS cinema_partner_assignments (
  user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  cinema_id UUID NOT NULL,
  city_id UUID NOT NULL,
  data_source TEXT NOT NULL DEFAULT 'provider' CHECK (data_source = 'provider'),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  assigned_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT cinema_partner_assignments_pk PRIMARY KEY (user_id, cinema_id),
  CONSTRAINT cinema_partner_assignments_cinema_fk
    FOREIGN KEY (cinema_id, city_id, data_source)
    REFERENCES cinemas(id, city_id, data_source)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_partner_assignments_user_active
  ON cinema_partner_assignments (user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_partner_assignments_cinema_active
  ON cinema_partner_assignments (cinema_id, is_active);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cinema_partner_assignments_updated_at'
  ) THEN
    CREATE TRIGGER trg_cinema_partner_assignments_updated_at
      BEFORE UPDATE ON cinema_partner_assignments
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;

-- 7. Partner submissions staging table (admin approval required before publishing)
CREATE TABLE IF NOT EXISTS partner_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cinema_id UUID NOT NULL,
  city_id UUID NOT NULL,
  data_source TEXT NOT NULL DEFAULT 'provider' CHECK (data_source = 'provider'),
  submitted_by_user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
  submission_type TEXT NOT NULL CHECK (submission_type IN ('cinema_profile', 'showtime_upsert')),
  target_slot_key TEXT NULL CHECK (target_slot_key IS NULL OR char_length(trim(target_slot_key)) BETWEEN 1 AND 180),
  proposed_payload JSONB NOT NULL CHECK (jsonb_typeof(proposed_payload) = 'object'),
  previous_snapshot JSONB NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  partner_note TEXT NULL CHECK (partner_note IS NULL OR char_length(partner_note) <= 500),
  review_note TEXT NULL CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  reviewed_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  published_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT partner_submissions_cinema_fk
    FOREIGN KEY (cinema_id, city_id, data_source)
    REFERENCES cinemas(id, city_id, data_source)
    ON DELETE CASCADE,
  CONSTRAINT partner_submissions_no_self_approval_chk
    CHECK (reviewed_by_user_id IS NULL OR reviewed_by_user_id <> submitted_by_user_id),
  CONSTRAINT partner_submissions_reject_note_chk
    CHECK (status <> 'rejected' OR (review_note IS NOT NULL AND char_length(trim(review_note)) > 0)),
  CONSTRAINT partner_submissions_review_fields_chk
    CHECK (
      (status = 'pending' AND reviewed_at IS NULL AND published_at IS NULL)
      OR (status = 'rejected' AND reviewed_at IS NOT NULL AND published_at IS NULL)
      OR (status = 'approved' AND reviewed_at IS NOT NULL AND published_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_partner_submissions_status_created
  ON partner_submissions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partner_submissions_cinema_created
  ON partner_submissions (cinema_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partner_submissions_submitter
  ON partner_submissions (submitted_by_user_id, created_at DESC);

-- Prevent duplicate pending submissions for the same cinema profile or showtime slot
CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_submissions_unique_pending
  ON partner_submissions (cinema_id, submission_type, COALESCE(target_slot_key, ''))
  WHERE status = 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_partner_submissions_updated_at'
  ) THEN
    CREATE TRIGGER trg_partner_submissions_updated_at
      BEFORE UPDATE ON partner_submissions
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;
