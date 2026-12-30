const SENSITIVE_KEY_RE =
  /^(password|passwordhash|password_hash|token|tokenhash|token_hash|authorization|cookie|secret|apikey|api_key)$/i;

export const ALLOWED_AUDIT_ACTIONS = new Set([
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
  'partner_integration.disabled',
]);

/**
 * Recursively strips sensitive keys before persisting audit JSON payloads.
 */
export function sanitizeAuditValue(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (depth > 4) return '[TRUNCATED]';
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeAuditValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(key)) continue;
      out[key] = sanitizeAuditValue(entry, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * Append-only audit log service backed by `admin_audit_logs` (Migration 007).
 * Never exposes UPDATE or DELETE methods.
 */
export function createAuditLogService({ pool } = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL pool with query() is required for audit logging.');
  }

  async function recordEvent({
    actor = null,
    action,
    targetType = null,
    targetId = null,
    previousState = null,
    newState = null,
    requestIpHash = null,
    metadata = {},
    client = null,
  } = {}) {
    if (!ALLOWED_AUDIT_ACTIONS.has(action)) {
      throw new TypeError(`Unsupported audit action "${action}".`);
    }

    const actorUserId = actor?.id ?? null;
    const actorEmail =
      typeof actor?.email === 'string' && actor.email.trim()
        ? actor.email.trim().toLowerCase().slice(0, 254)
        : 'unknown';
    const actorRole =
      actor?.role &&
      ['viewer', 'reviewer', 'admin', 'cinema_partner', 'anonymous', 'system'].includes(actor.role)
        ? actor.role
        : 'anonymous';

    const cleanPrev = previousState !== null ? sanitizeAuditValue(previousState) : null;
    const cleanNext = newState !== null ? sanitizeAuditValue(newState) : null;
    const cleanMeta =
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? sanitizeAuditValue(metadata)
        : {};

    const runner = client && typeof client.query === 'function' ? client : pool;
    const result = await runner.query(
      `INSERT INTO admin_audit_logs (
         actor_user_id, actor_email, actor_role, action,
         target_type, target_id, previous_state, new_state,
         request_ip_hash, metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::jsonb)
       RETURNING id, actor_user_id, actor_email, actor_role, action,
                 target_type, target_id, previous_state, new_state,
                 metadata, created_at`,
      [
        actorUserId,
        actorEmail,
        actorRole,
        action,
        targetType ? String(targetType).slice(0, 80) : null,
        targetId ? String(targetId).slice(0, 200) : null,
        cleanPrev !== null ? JSON.stringify(cleanPrev) : null,
        cleanNext !== null ? JSON.stringify(cleanNext) : null,
        requestIpHash ?? null,
        JSON.stringify(cleanMeta),
      ]
    );
    return result.rows[0] ?? null;
  }

  async function listAuditLogs({ action = null, actorEmail = null, limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new RangeError('limit must be an integer between 1 and 200.');
    }
    const clauses = [];
    const params = [];

    if (action !== null && action !== '') {
      if (!ALLOWED_AUDIT_ACTIONS.has(action)) {
        throw new TypeError(`Invalid audit action filter "${action}".`);
      }
      params.push(action);
      clauses.push(`action = $${params.length}`);
    }

    if (actorEmail !== null && actorEmail !== '') {
      if (typeof actorEmail !== 'string' || actorEmail.trim().length > 254) {
        throw new RangeError('actorEmail must be a valid string up to 254 characters.');
      }
      params.push(actorEmail.trim().toLowerCase());
      clauses.push(`lower(actor_email) = $${params.length}`);
    }

    params.push(limit);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT id, actor_user_id, actor_email, actor_role, action,
              target_type, target_id, previous_state, new_state,
              metadata, created_at
         FROM admin_audit_logs
         ${whereSql}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
      params
    );
    return result.rows;
  }

  return Object.freeze({ recordEvent, listAuditLogs });
}
