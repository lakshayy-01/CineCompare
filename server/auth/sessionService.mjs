import {
  generateSessionToken,
  hashClientIp,
  hashOpaqueToken,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from './passwords.mjs';

export const ADMIN_ROLES = Object.freeze(['viewer', 'reviewer', 'admin', 'cinema_partner']);

export const ROLE_PERMISSIONS = Object.freeze({
  viewer: Object.freeze(['review:read', 'partner_review:read']),
  reviewer: Object.freeze([
    'review:read',
    'review:decide',
    'partner_review:read',
    'partner_review:decide',
  ]),
  admin: Object.freeze([
    'review:read',
    'review:decide',
    'audit:read',
    'sessions:revoke_any',
    'partner_review:read',
    'partner_review:decide',
    'partner:manage',
    'partner_integrations:read',
    'partner_integrations:manage',
  ]),
  cinema_partner: Object.freeze(['partner:read_own', 'partner:submit_own']),
});

export const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_MAX_FAILED_LOGINS = 5;
export const DEFAULT_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthError extends Error {
  constructor(code, status, message, extra = {}) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = extra.retryAfterSeconds ?? null;
  }
}

export function hasPermission(role, permission) {
  const perms = ROLE_PERMISSIONS[role];
  return Array.isArray(perms) && perms.includes(permission);
}

function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

function resolvePositiveMs(raw, fallback) {
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : fallback;
}

/**
 * Server-side admin authentication & session management backed by PostgreSQL
 * (`admin_users` + `admin_sessions`, Migration 007).
 *
 * Security invariants:
 * - Individual reviewer identities (no shared static token).
 * - Plaintext session tokens are returned once at login and NEVER stored in DB.
 * - Only SHA-256 token digests are stored server-side.
 * - Supports absolute expiry, idle timeout, logout revocation, and admin revocation.
 * - Protects login with scrypt, dummy timing verify, and per-account lockout.
 */
export function createAdminAuthService({
  pool,
  auditLog = null,
  nowFn = () => Date.now(),
  sessionTtlMs = resolvePositiveMs(process.env.CINECOMPARE_AUTH_SESSION_TTL_MS, DEFAULT_SESSION_TTL_MS),
  idleTimeoutMs = resolvePositiveMs(process.env.CINECOMPARE_AUTH_IDLE_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS),
  maxFailedLogins = DEFAULT_MAX_FAILED_LOGINS,
  lockoutDurationMs = DEFAULT_LOCKOUT_DURATION_MS,
  ipHashSalt = process.env.CINECOMPARE_AUTH_IP_HASH_SALT ?? '',
} = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL pool with query() is required for admin authentication.');
  }

  async function safeAudit(event, client = null) {
    if (!auditLog || typeof auditLog.recordEvent !== 'function') return;
    await auditLog.recordEvent({ ...event, client });
  }

  async function login({ email, password, clientIp = null, userAgent = null } = {}) {
    const cleanEmail = normalizeEmail(email);
    const ipHash = hashClientIp(clientIp, ipHashSalt);
    const cleanUa = typeof userAgent === 'string' && userAgent.trim() ? userAgent.trim().slice(0, 300) : null;

    if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254 || typeof password !== 'string' || !password) {
      await verifyDummyPassword(password);
      await safeAudit({
        actor: { id: null, email: cleanEmail || 'invalid-email', role: 'anonymous' },
        action: 'auth.login_failed',
        requestIpHash: ipHash,
        metadata: { reason: 'malformed_credentials' },
      });
      throw new AuthError('INVALID_CREDENTIALS', 401, 'Invalid email or password.');
    }

    const userRes = await pool.query(
      `SELECT id, email, display_name, password_hash, role, is_active,
              failed_login_attempts, locked_until
         FROM admin_users
        WHERE email = $1
        LIMIT 1`,
      [cleanEmail]
    );
    const user = userRes.rows[0];
    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();

    if (!user || !user.is_active) {
      await verifyDummyPassword(password);
      await safeAudit({
        actor: { id: user?.id ?? null, email: cleanEmail, role: user?.role ?? 'anonymous' },
        action: 'auth.login_failed',
        requestIpHash: ipHash,
        metadata: { reason: user ? 'account_disabled' : 'user_not_found' },
      });
      throw new AuthError('INVALID_CREDENTIALS', 401, 'Invalid email or password.');
    }

    const lockedUntilMs = user.locked_until ? Date.parse(String(user.locked_until)) : 0;
    if (lockedUntilMs > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
      await safeAudit({
        actor: { id: user.id, email: user.email, role: user.role },
        action: 'auth.login_failed',
        requestIpHash: ipHash,
        metadata: { reason: 'account_locked' },
      });
      throw new AuthError(
        'ACCOUNT_LOCKED',
        429,
        'Account is temporarily locked due to repeated failed login attempts.',
        { retryAfterSeconds }
      );
    }

    const passwordOk = await verifyPassword(password, user.password_hash);
    if (!passwordOk) {
      const nextAttempts = Number(user.failed_login_attempts ?? 0) + 1;
      const shouldLock = nextAttempts >= maxFailedLogins;
      const lockUntilIso = shouldLock ? new Date(nowMs + lockoutDurationMs).toISOString() : null;

      await pool.query(
        `UPDATE admin_users
            SET failed_login_attempts = $2,
                locked_until = $3::timestamptz,
                updated_at = $4::timestamptz
          WHERE id = $1`,
        [user.id, nextAttempts, lockUntilIso, nowIso]
      );
      await safeAudit({
        actor: { id: user.id, email: user.email, role: user.role },
        action: 'auth.login_failed',
        requestIpHash: ipHash,
        metadata: { reason: 'bad_password', locked: shouldLock },
      });
      // Return generic 401 on wrong password so callers cannot probe exact lock thresholds.
      throw new AuthError('INVALID_CREDENTIALS', 401, 'Invalid email or password.');
    }

    const token = generateSessionToken();
    const tokenHash = hashOpaqueToken(token);
    const expiresAtIso = new Date(nowMs + sessionTtlMs).toISOString();

    await pool.query(
      `UPDATE admin_users
          SET failed_login_attempts = 0,
              locked_until = NULL,
              last_login_at = $2::timestamptz,
              updated_at = $2::timestamptz
        WHERE id = $1`,
      [user.id, nowIso]
    );

    const sessionRes = await pool.query(
      `INSERT INTO admin_sessions (
         user_id, token_hash, expires_at, created_at, last_seen_at, created_ip_hash, user_agent
       )
       VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $4::timestamptz, $5, $6)
       RETURNING id, expires_at`,
      [user.id, tokenHash, expiresAtIso, nowIso, ipHash, cleanUa]
    );

    await safeAudit({
      actor: { id: user.id, email: user.email, role: user.role },
      action: 'auth.login_succeeded',
      targetType: 'admin_session',
      targetId: sessionRes.rows[0]?.id ?? null,
      requestIpHash: ipHash,
      metadata: { expiresAt: expiresAtIso },
    });

    return {
      token,
      expiresAt: expiresAtIso,
      idleTimeoutSeconds: Math.round(idleTimeoutMs / 1000),
      user: sanitizeUser(user),
    };
  }

  async function authenticateSession(token) {
    if (typeof token !== 'string' || !token.trim()) {
      throw new AuthError('UNAUTHORIZED', 401, 'Valid Bearer session token is required.');
    }
    const tokenHash = hashOpaqueToken(token.trim());
    const res = await pool.query(
      `SELECT s.id AS session_id, s.user_id, s.expires_at, s.revoked_at, s.last_seen_at,
              u.id, u.email, u.display_name, u.role, u.is_active
         FROM admin_sessions AS s
         JOIN admin_users AS u ON u.id = s.user_id
        WHERE s.token_hash = $1
        LIMIT 1`,
      [tokenHash]
    );
    const row = res.rows[0];
    if (!row || row.revoked_at !== null || !row.is_active) {
      throw new AuthError('UNAUTHORIZED', 401, 'Session is invalid or has been revoked.');
    }

    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const expiresMs = Date.parse(String(row.expires_at));
    const lastSeenMs = Date.parse(String(row.last_seen_at));
    const isExpired = !Number.isFinite(expiresMs) || expiresMs <= nowMs;
    const isIdleExpired = !Number.isFinite(lastSeenMs) || lastSeenMs + idleTimeoutMs <= nowMs;

    if (isExpired || isIdleExpired) {
      await pool.query(
        `UPDATE admin_sessions
            SET revoked_at = $2::timestamptz
          WHERE id = $1 AND revoked_at IS NULL`,
        [row.session_id, nowIso]
      );
      throw new AuthError(
        'SESSION_EXPIRED',
        401,
        isIdleExpired ? 'Session timed out due to inactivity.' : 'Session has expired.'
      );
    }

    await pool.query(
      `UPDATE admin_sessions SET last_seen_at = $2::timestamptz WHERE id = $1`,
      [row.session_id, nowIso]
    );

    return {
      sessionId: row.session_id,
      expiresAt: new Date(expiresMs).toISOString(),
      user: sanitizeUser(row),
    };
  }

  async function logout({ token, actor = null, clientIp = null } = {}) {
    if (typeof token !== 'string' || !token.trim()) {
      throw new AuthError('UNAUTHORIZED', 401, 'Valid Bearer session token is required.');
    }
    const nowIso = new Date(nowFn()).toISOString();
    const tokenHash = hashOpaqueToken(token.trim());
    const res = await pool.query(
      `UPDATE admin_sessions
          SET revoked_at = $2::timestamptz
        WHERE token_hash = $1 AND revoked_at IS NULL
        RETURNING id, user_id`,
      [tokenHash, nowIso]
    );
    const revoked = res.rows[0];
    if (revoked) {
      await safeAudit({
        actor,
        action: 'auth.logout',
        targetType: 'admin_session',
        targetId: revoked.id,
        requestIpHash: hashClientIp(clientIp, ipHashSalt),
      });
    }
    return { loggedOut: Boolean(revoked) };
  }

  async function revokeUserSessions({ targetUserId, actor, clientIp = null, client = null } = {}) {
    if (!actor || !actor.id) {
      throw new AuthError('UNAUTHORIZED', 401, 'Authentication required.');
    }
    const effectiveTargetId = targetUserId || actor.id;
    if (effectiveTargetId !== actor.id && !hasPermission(actor.role, 'sessions:revoke_any')) {
      throw new AuthError('FORBIDDEN', 403, 'Insufficient role to revoke another user\'s sessions.');
    }
    const nowIso = new Date(nowFn()).toISOString();
    const runner = client && typeof client.query === 'function' ? client : pool;
    const res = await runner.query(
      `UPDATE admin_sessions
          SET revoked_at = $2::timestamptz
        WHERE user_id = $1 AND revoked_at IS NULL
        RETURNING id`,
      [effectiveTargetId, nowIso]
    );
    const revokedCount = res.rows.length;
    await safeAudit(
      {
        actor,
        action: 'auth.session_revoked',
        targetType: 'admin_user',
        targetId: effectiveTargetId,
        requestIpHash: hashClientIp(clientIp, ipHashSalt),
        metadata: { revokedCount },
      },
      client
    );
    return { revokedCount, targetUserId: effectiveTargetId };
  }

  async function createAdminUser({
    email,
    displayName,
    password,
    role,
    actor = { id: null, email: 'cli-bootstrap', role: 'system' },
    client = null,
  } = {}) {
    const cleanEmail = normalizeEmail(email);
    if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 254) {
      throw new TypeError('A valid email address is required.');
    }
    const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
    if (!cleanName || cleanName.length > 120) {
      throw new TypeError('Display name must be between 1 and 120 characters.');
    }
    if (!ADMIN_ROLES.includes(role)) {
      throw new TypeError(`Role must be one of: ${ADMIN_ROLES.join(', ')}.`);
    }

    const passwordHash = await hashPassword(password);
    const runner = client && typeof client.query === 'function' ? client : pool;
    const res = await runner.query(
      `INSERT INTO admin_users (email, display_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id, email, display_name, role, is_active, created_at`,
      [cleanEmail, cleanName, passwordHash, role]
    );
    const created = res.rows[0];
    await safeAudit(
      {
        actor,
        action: 'user.created',
        targetType: 'admin_user',
        targetId: created.id,
        newState: { email: created.email, displayName: created.display_name, role: created.role },
      },
      client
    );
    return sanitizeUser(created);
  }

  return Object.freeze({
    login,
    authenticateSession,
    logout,
    revokeUserSessions,
    createAdminUser,
  });
}
