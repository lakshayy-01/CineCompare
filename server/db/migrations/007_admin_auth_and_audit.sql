-- CineCompare PostgreSQL 16+ Schema — Migration 007 (Stage D1 Admin Auth, RBAC, Sessions & Audit Log)
-- Non-destructive evolution supporting individual reviewer identities, role-based access
-- control, hashed opaque session tokens with expiry/idle/revocation, and immutable
-- append-only audit logging.
--
-- Strict separation from consumer data:
-- - Does NOT create consumer user/account/payment/booking tables.
-- - Does NOT alter demo or canonical movie pricing/showtime behavior.
-- - Preserves provider_movie_match_reviews composite FK to provider-sourced canonical movies.
-- - Applied once via server/db/migrate.mjs (SHA-256 tracked in schema_migrations).

CREATE TABLE IF NOT EXISTS admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE CHECK (
    email = lower(trim(email))
    AND char_length(email) BETWEEN 3 AND 254
    AND position('@' in email) > 1
  ),
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 120),
  password_hash TEXT NOT NULL CHECK (char_length(password_hash) >= 40),
  role TEXT NOT NULL CHECK (role IN ('viewer', 'reviewer', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  locked_until TIMESTAMPTZ NULL,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_users_role_active
  ON admin_users (role, is_active);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  -- SHA-256 hex digest of a 256-bit random opaque bearer token; plaintext is never stored.
  token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_ip_hash TEXT NULL CHECK (created_ip_hash IS NULL OR char_length(created_ip_hash) = 64),
  user_agent TEXT NULL CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
  CONSTRAINT admin_sessions_expiry_chk CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user_active
  ON admin_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL CHECK (char_length(trim(actor_email)) BETWEEN 1 AND 254),
  actor_role TEXT NOT NULL CHECK (actor_role IN ('viewer', 'reviewer', 'admin', 'anonymous', 'system')),
  action TEXT NOT NULL CHECK (action IN (
    'auth.login_succeeded',
    'auth.login_failed',
    'auth.logout',
    'auth.session_revoked',
    'review.approved',
    'review.rejected',
    'user.created',
    'user.updated'
  )),
  target_type TEXT NULL CHECK (target_type IS NULL OR char_length(target_type) <= 80),
  target_id TEXT NULL CHECK (target_id IS NULL OR char_length(target_id) <= 200),
  previous_state JSONB NULL,
  new_state JSONB NULL,
  request_ip_hash TEXT NULL CHECK (request_ip_hash IS NULL OR char_length(request_ip_hash) = 64),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON admin_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_action_created
  ON admin_audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor_email
  ON admin_audit_logs (lower(actor_email), created_at DESC);

-- Enforce append-only semantics on admin_audit_logs at the database layer.
CREATE OR REPLACE FUNCTION prevent_admin_audit_logs_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only; % operations are forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_admin_audit_logs_mutation();

-- Optional attribution link on manual match reviews (nullable for legacy records).
ALTER TABLE provider_movie_match_reviews
  ADD COLUMN IF NOT EXISTS reviewed_by_user_id UUID NULL REFERENCES admin_users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_provider_movie_match_reviews_reviewer
  ON provider_movie_match_reviews (reviewed_by_user_id)
  WHERE reviewed_by_user_id IS NOT NULL;
