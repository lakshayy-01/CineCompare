-- CineCompare PostgreSQL 16+ Schema — Migration 010 (Phase 8A: Partner Integrations)
-- Non-destructive evolution adding a server-only authorized cinema partner integration
-- registry & connection configuration table.
--
-- Design & security guarantees:
--   1. ZERO secret/API-key/token/password columns stored in PostgreSQL.
--      Only environment-variable names under the CINECOMPARE_PARTNER_* namespace
--      are permitted (never VITE_*, DATABASE_URL, PG*, TMDB_*, or auth secrets).
--   2. Strictly scoped to data_source = 'provider' and is_demo = FALSE.
--      Demo records and demo cinemas can NEVER be linked to a partner integration.
--   3. Manual review is engine-enforced (requires_manual_review = TRUE CHECK).
--   4. Base URLs must use strict HTTPS (when provided).
--   5. Reuses provider_registry, cinemas composite FK, admin_users, and append-only
--      admin_audit_logs. Zero booking, seat-locking, payment, or live-scraping tables.

-- 1. Extend admin_audit_logs action allowlist for partner integration lifecycle events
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
      AND a.attname = 'action'
  LOOP
    EXECUTE format('ALTER TABLE admin_audit_logs DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE admin_audit_logs
  DROP CONSTRAINT IF EXISTS admin_audit_logs_action_chk,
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
      'partner_submission.rejected',
      'partner_integration.created',
      'partner_integration.updated',
      'partner_integration.validated',
      'partner_integration.disabled'
    ));

-- 2. Partner integration registry & connection config (NO secrets stored in DB)
CREATE TABLE IF NOT EXISTS partner_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL CHECK (
    provider_name ~ '^[a-z][a-z0-9_-]{2,63}$'
    AND provider_name NOT IN ('demo', 'tmdb', 'cinecompare-demo')
  ),
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 120),
  data_source TEXT NOT NULL DEFAULT 'provider' CHECK (data_source = 'provider'),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE CHECK (is_demo = FALSE),

  -- Optional link to a single provider-scoped cinema (NULL = chain/aggregator integration)
  cinema_id UUID NULL,
  city_id UUID NULL,

  integration_mode TEXT NOT NULL CHECK (
    integration_mode IN ('manual_portal', 'pull_api', 'webhook_push')
  ),
  base_url TEXT NULL CHECK (
    base_url IS NULL OR base_url ~ '^https://'
  ),

  -- Credential references ONLY (actual secret values live strictly in server env/secret manager)
  auth_scheme TEXT NOT NULL DEFAULT 'none' CHECK (
    auth_scheme IN ('none', 'bearer_env', 'api_key_header_env', 'hmac_sha256_env')
  ),
  credential_env_var TEXT NULL CHECK (
    credential_env_var IS NULL OR credential_env_var ~ '^CINECOMPARE_PARTNER_[A-Z0-9_]{2,64}$'
  ),
  auth_header_name TEXT NULL CHECK (
    auth_header_name IS NULL OR auth_header_name ~ '^[A-Za-z0-9-]{3,64}$'
  ),

  -- Bounded operational guardrails
  timeout_ms INTEGER NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 30000),
  max_requests_per_minute INTEGER NOT NULL DEFAULT 30 CHECK (max_requests_per_minute BETWEEN 1 AND 600),
  poll_interval_minutes INTEGER NOT NULL DEFAULT 60 CHECK (poll_interval_minutes BETWEEN 5 AND 1440),

  -- Authorization & safety gates
  commercial_agreement_verified BOOLEAN NOT NULL DEFAULT FALSE,
  requires_manual_review BOOLEAN NOT NULL DEFAULT TRUE CHECK (requires_manual_review = TRUE),
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,

  status TEXT NOT NULL DEFAULT 'unconfigured' CHECK (
    status IN ('unconfigured', 'configured', 'verified', 'degraded', 'disabled', 'error')
  ),
  last_validated_at TIMESTAMPTZ NULL,
  last_sync_at TIMESTAMPTZ NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error_code TEXT NULL CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 80),
  last_error_message TEXT NULL CHECK (last_error_message IS NULL OR char_length(last_error_message) <= 600),
  disabled_reason TEXT NULL CHECK (disabled_reason IS NULL OR char_length(disabled_reason) <= 300),

  created_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT partner_integrations_provider_uq UNIQUE (provider_name, data_source),
  CONSTRAINT partner_integrations_provider_fk
    FOREIGN KEY (provider_name, data_source)
    REFERENCES provider_registry(provider_name, data_source)
    ON DELETE RESTRICT,
  CONSTRAINT partner_integrations_cinema_city_pair_chk
    CHECK ((cinema_id IS NULL) = (city_id IS NULL)),
  CONSTRAINT partner_integrations_cinema_fk
    FOREIGN KEY (cinema_id, city_id, data_source)
    REFERENCES cinemas(id, city_id, data_source)
    ON DELETE CASCADE,
  CONSTRAINT partner_integrations_auth_env_required_chk
    CHECK (auth_scheme = 'none' OR credential_env_var IS NOT NULL),
  CONSTRAINT partner_integrations_header_required_chk
    CHECK (auth_scheme <> 'api_key_header_env' OR auth_header_name IS NOT NULL),
  CONSTRAINT partner_integrations_pull_url_required_chk
    CHECK (integration_mode <> 'pull_api' OR base_url IS NOT NULL),
  CONSTRAINT partner_integrations_enable_requires_agreement_chk
    CHECK (NOT is_enabled OR commercial_agreement_verified = TRUE)
);

CREATE INDEX IF NOT EXISTS idx_partner_integrations_status
  ON partner_integrations (status, is_enabled, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_partner_integrations_cinema
  ON partner_integrations (cinema_id)
  WHERE cinema_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_partner_integrations_updated_at'
  ) THEN
    CREATE TRIGGER trg_partner_integrations_updated_at
      BEFORE UPDATE ON partner_integrations
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;
