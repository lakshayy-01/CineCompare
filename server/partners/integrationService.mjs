import { isIP } from 'node:net';
import {
  ALLOWED_AUTH_SCHEMES,
  CredentialConfigError,
  inspectPartnerCredentialStatus,
  redactPartnerErrorMessage,
  resolvePartnerCredentialHandle,
  validateAuthHeaderName,
  validatePartnerCredentialEnvVar,
} from './credentials.mjs';

export const ALLOWED_INTEGRATION_MODES = new Set([
  'manual_portal',
  'pull_api',
  'webhook_push',
]);

export const ALLOWED_INTEGRATION_STATUSES = new Set([
  'unconfigured',
  'configured',
  'verified',
  'degraded',
  'disabled',
  'error',
]);

const PROVIDER_NAME_RE = /^[a-z][a-z0-9_-]{2,63}$/;
const RESERVED_PROVIDER_NAMES = new Set(['demo', 'tmdb', 'cinecompare-demo']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PartnerIntegrationError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'PartnerIntegrationError';
    this.code = code;
    this.status = status;
  }
}

function isBlockedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIpv6(rawIp) {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true; // link-local
  }
  if (ip.startsWith('ff')) return true; // multicast
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (isIP(mapped) === 4) return isBlockedIpv4(mapped);
    return true;
  }
  return false;
}

/**
 * Validates partner API base URL with strict HTTPS and SSRF host restrictions.
 * Blocks embedded credentials, query strings, fragments, localhost, internal DNS
 * suffixes, and private/loopback/link-local IP addresses.
 */
export function validatePartnerBaseUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') return null;
  if (typeof rawUrl !== 'string') {
    throw new PartnerIntegrationError('INVALID_BASE_URL', 400, 'baseUrl must be a string or null.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.length > 300) {
    throw new PartnerIntegrationError(
      'INVALID_BASE_URL',
      400,
      'baseUrl must not exceed 300 characters.'
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PartnerIntegrationError('INVALID_BASE_URL', 400, 'baseUrl is not a valid URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new PartnerIntegrationError(
      'INVALID_BASE_URL',
      400,
      'Partner integration baseUrl must use HTTPS.'
    );
  }
  if (parsed.username || parsed.password) {
    throw new PartnerIntegrationError(
      'INVALID_BASE_URL',
      400,
      'baseUrl must not contain embedded credentials.'
    );
  }
  if (parsed.search || parsed.hash) {
    throw new PartnerIntegrationError(
      'INVALID_BASE_URL',
      400,
      'baseUrl must not contain query strings or URL fragments.'
    );
  }

  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (!bareHost) {
    throw new PartnerIntegrationError('INVALID_BASE_URL', 400, 'baseUrl must include a valid host.');
  }

  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.home.arpa')
  ) {
    throw new PartnerIntegrationError(
      'FORBIDDEN_BASE_URL_HOST',
      400,
      'Local or internal hostnames are not permitted for partner baseUrl.'
    );
  }

  const ipVersion = isIP(bareHost);
  if (ipVersion === 4 && isBlockedIpv4(bareHost)) {
    throw new PartnerIntegrationError(
      'FORBIDDEN_BASE_URL_HOST',
      400,
      'Private, loopback, or link-local IPv4 addresses are not permitted for partner baseUrl.'
    );
  }
  if (ipVersion === 6 && isBlockedIpv6(bareHost)) {
    throw new PartnerIntegrationError(
      'FORBIDDEN_BASE_URL_HOST',
      400,
      'Private, loopback, or link-local IPv6 addresses are not permitted for partner baseUrl.'
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

function validateBoundedInt(raw, fieldName, min, max, fallback) {
  if (raw === undefined || raw === null) return fallback;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new PartnerIntegrationError(
      'INVALID_FIELD',
      400,
      `${fieldName} must be an integer between ${min} and ${max}.`
    );
  }
  return num;
}

function validateProviderName(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new PartnerIntegrationError('INVALID_PROVIDER_NAME', 400, 'providerName is required.');
  }
  const normalized = raw.trim().toLowerCase();
  if (!PROVIDER_NAME_RE.test(normalized)) {
    throw new PartnerIntegrationError(
      'INVALID_PROVIDER_NAME',
      400,
      'providerName must match ^[a-z][a-z0-9_-]{2,63}$.'
    );
  }
  if (RESERVED_PROVIDER_NAMES.has(normalized)) {
    throw new PartnerIntegrationError(
      'RESERVED_PROVIDER_NAME',
      400,
      `providerName "${normalized}" is reserved and cannot be used for partner integrations.`
    );
  }
  return normalized;
}

/**
 * Validates and normalizes a partner integration configuration payload.
 * Never accepts secret values, disables manual review, or mixes demo/provider scopes.
 */
export function validateIntegrationConfig(input, { isUpdate = false, existing = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PartnerIntegrationError('INVALID_PAYLOAD', 400, 'Integration payload must be an object.');
  }

  // Reject any attempt to send raw secrets or bypass manual review
  for (const forbiddenKey of [
    'apiKey',
    'api_key',
    'secret',
    'token',
    'password',
    'accessToken',
    'bearerToken',
    'clientSecret',
  ]) {
    if (Object.prototype.hasOwnProperty.call(input, forbiddenKey)) {
      throw new PartnerIntegrationError(
        'RAW_SECRET_NOT_ALLOWED',
        400,
        `Do not send raw secret field "${forbiddenKey}". Store secrets in server env vars and reference via credentialEnvVar.`
      );
    }
  }

  if (input.requiresManualReview === false) {
    throw new PartnerIntegrationError(
      'MANUAL_REVIEW_REQUIRED',
      400,
      'Manual review cannot be disabled for partner integrations in Phase 8A.'
    );
  }

  const providerName = isUpdate
    ? existing.provider_name
    : validateProviderName(input.providerName);

  const displayNameRaw =
    input.displayName !== undefined ? input.displayName : existing?.display_name;
  if (typeof displayNameRaw !== 'string' || !displayNameRaw.trim()) {
    throw new PartnerIntegrationError('INVALID_FIELD', 400, 'displayName is required.');
  }
  const displayName = displayNameRaw.trim();
  if (displayName.length > 120) {
    throw new PartnerIntegrationError(
      'INVALID_FIELD',
      400,
      'displayName must not exceed 120 characters.'
    );
  }

  const cinemaIdRaw =
    input.cinemaId !== undefined ? input.cinemaId : existing?.cinema_id ?? null;
  let cinemaId = null;
  if (cinemaIdRaw !== null && cinemaIdRaw !== '') {
    if (typeof cinemaIdRaw !== 'string' || !UUID_RE.test(cinemaIdRaw.trim())) {
      throw new PartnerIntegrationError('INVALID_CINEMA_ID', 400, 'cinemaId must be a valid UUID or null.');
    }
    cinemaId = cinemaIdRaw.trim().toLowerCase();
  }

  const integrationMode =
    input.integrationMode !== undefined ? input.integrationMode : existing?.integration_mode;
  if (typeof integrationMode !== 'string' || !ALLOWED_INTEGRATION_MODES.has(integrationMode)) {
    throw new PartnerIntegrationError(
      'INVALID_INTEGRATION_MODE',
      400,
      'integrationMode must be one of: manual_portal, pull_api, webhook_push.'
    );
  }

  const baseUrlRaw =
    input.baseUrl !== undefined ? input.baseUrl : existing?.base_url ?? null;
  const baseUrl = validatePartnerBaseUrl(baseUrlRaw);
  if (integrationMode === 'pull_api' && !baseUrl) {
    throw new PartnerIntegrationError(
      'MISSING_BASE_URL',
      400,
      'baseUrl (HTTPS) is required when integrationMode is "pull_api".'
    );
  }

  const authScheme =
    input.authScheme !== undefined ? input.authScheme : existing?.auth_scheme ?? 'none';
  if (typeof authScheme !== 'string' || !ALLOWED_AUTH_SCHEMES.has(authScheme)) {
    throw new PartnerIntegrationError(
      'INVALID_AUTH_SCHEME',
      400,
      'authScheme must be one of: none, bearer_env, api_key_header_env, hmac_sha256_env.'
    );
  }

  let credentialEnvVar;
  let authHeaderName;
  try {
    const rawEnvVar =
      input.credentialEnvVar !== undefined
        ? input.credentialEnvVar
        : existing?.credential_env_var ?? null;
    credentialEnvVar =
      authScheme === 'none' ? null : validatePartnerCredentialEnvVar(rawEnvVar);
    if (authScheme !== 'none' && !credentialEnvVar) {
      throw new CredentialConfigError(
        'MISSING_CREDENTIAL_ENV_VAR',
        'credentialEnvVar is required when authScheme is not "none".'
      );
    }

    const rawHeader =
      input.authHeaderName !== undefined
        ? input.authHeaderName
        : existing?.auth_header_name ?? null;
    authHeaderName = validateAuthHeaderName(rawHeader, authScheme);
  } catch (err) {
    if (err instanceof CredentialConfigError) {
      throw new PartnerIntegrationError(err.code, 400, err.message);
    }
    throw err;
  }

  const timeoutMs = validateBoundedInt(
    input.timeoutMs !== undefined ? input.timeoutMs : existing?.timeout_ms,
    'timeoutMs',
    1000,
    30_000,
    10_000
  );
  const maxRequestsPerMinute = validateBoundedInt(
    input.maxRequestsPerMinute !== undefined
      ? input.maxRequestsPerMinute
      : existing?.max_requests_per_minute,
    'maxRequestsPerMinute',
    1,
    600,
    30
  );
  const pollIntervalMinutes = validateBoundedInt(
    input.pollIntervalMinutes !== undefined
      ? input.pollIntervalMinutes
      : existing?.poll_interval_minutes,
    'pollIntervalMinutes',
    5,
    1440,
    60
  );

  const commercialAgreementVerified =
    input.commercialAgreementVerified !== undefined
      ? Boolean(input.commercialAgreementVerified)
      : Boolean(existing?.commercial_agreement_verified ?? false);

  const isEnabled =
    input.isEnabled !== undefined ? Boolean(input.isEnabled) : Boolean(existing?.is_enabled ?? false);

  return {
    providerName,
    displayName,
    cinemaId,
    integrationMode,
    baseUrl,
    authScheme,
    credentialEnvVar,
    authHeaderName,
    timeoutMs,
    maxRequestsPerMinute,
    pollIntervalMinutes,
    commercialAgreementVerified,
    requiresManualReview: true,
    isEnabled,
  };
}

function computeConfiguredStatus(config, credentialStatus) {
  if (!config.commercialAgreementVerified || !credentialStatus.configured) {
    return 'unconfigured';
  }
  return 'configured';
}

function formatIntegrationRow(row, env) {
  const credentialStatus = inspectPartnerCredentialStatus(row, env);
  return {
    id: row.id,
    providerName: row.provider_name,
    displayName: row.display_name,
    dataSource: row.data_source,
    isDemo: false,
    cinemaId: row.cinema_id ?? null,
    cityId: row.city_id ?? null,
    integrationMode: row.integration_mode,
    baseUrl: row.base_url ?? null,
    authScheme: row.auth_scheme,
    credentialEnvVar: row.credential_env_var ?? null,
    authHeaderName: row.auth_header_name ?? null,
    credentialConfigured: credentialStatus.configured,
    credentialStatusCode: credentialStatus.code,
    missingEnvVars: credentialStatus.missingEnvVars,
    timeoutMs: Number(row.timeout_ms),
    maxRequestsPerMinute: Number(row.max_requests_per_minute),
    pollIntervalMinutes: Number(row.poll_interval_minutes),
    commercialAgreementVerified: Boolean(row.commercial_agreement_verified),
    requiresManualReview: true,
    isEnabled: Boolean(row.is_enabled),
    status: row.status,
    lastValidatedAt: row.last_validated_at ?? null,
    lastSyncAt: row.last_sync_at ?? null,
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    lastErrorCode: row.last_error_code ?? null,
    lastErrorMessage: row.last_error_message ?? null,
    disabledReason: row.disabled_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizeDbError(fallbackMsg, err) {
  if (err instanceof PartnerIntegrationError) return err;
  return new PartnerIntegrationError('INTEGRATION_DB_ERROR', 500, fallbackMsg);
}

/**
 * Server-only service managing authorized cinema partner integration configs,
 * credential-reference validation, connection status tracking, and audit events.
 *
 * Guarantees:
 * - Zero raw credentials stored in DB or returned in API responses / audit logs.
 * - Strict data_source='provider' isolation (never links demo cinemas).
 * - Manual review is always enforced (requires_manual_review = TRUE).
 * - Never fabricates live cinema API responses when no connector/probe is registered.
 */
export function createPartnerIntegrationService({
  pool,
  auditLog = null,
  env = process.env,
  nowFn = () => Date.now(),
  probeFn = null,
} = {}) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool with query() and connect() is required.');
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original error surfaces
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function recordAudit(client, event) {
    if (!auditLog || typeof auditLog.recordEvent !== 'function') return;
    await auditLog.recordEvent({ ...event, client });
  }

  async function resolveProviderCinema(client, cinemaId) {
    if (!cinemaId) return { cinemaId: null, cityId: null };
    const res = await client.query(
      `SELECT id, city_id, data_source
         FROM cinemas
        WHERE id = $1 AND data_source = 'provider'
        LIMIT 1`,
      [cinemaId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new PartnerIntegrationError(
        'CINEMA_NOT_FOUND',
        404,
        'Target provider cinema was not found (demo cinemas cannot be linked to partner integrations).'
      );
    }
    return { cinemaId: row.id, cityId: row.city_id };
  }

  function assertEnableGates(config, credentialStatus) {
    if (!config.isEnabled) return;
    if (!config.commercialAgreementVerified) {
      throw new PartnerIntegrationError(
        'COMMERCIAL_AGREEMENT_REQUIRED',
        422,
        'Integration cannot be enabled until commercialAgreementVerified is true.'
      );
    }
    if (!credentialStatus.configured) {
      throw new PartnerIntegrationError(
        'CREDENTIALS_NOT_CONFIGURED',
        422,
        'Integration cannot be enabled while required server-side credentials are missing.'
      );
    }
  }

  async function listIntegrations({ status = null, limit = 50 } = {}) {
    if (status !== null && status !== '' && !ALLOWED_INTEGRATION_STATUSES.has(status)) {
      throw new PartnerIntegrationError('INVALID_STATUS_FILTER', 400, 'Invalid status filter.');
    }
    const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 100 ? limit : 50;
    const params = [];
    let whereSql = `WHERE data_source = 'provider'`;
    if (status) {
      params.push(status);
      whereSql += ` AND status = $${params.length}`;
    }
    params.push(safeLimit);

    const res = await pool.query(
      `SELECT *
         FROM partner_integrations
         ${whereSql}
         ORDER BY updated_at DESC
         LIMIT $${params.length}`,
      params
    );
    return res.rows.map((row) => formatIntegrationRow(row, env));
  }

  async function getIntegrationById({ integrationId } = {}) {
    if (typeof integrationId !== 'string' || !UUID_RE.test(integrationId.trim())) {
      throw new PartnerIntegrationError('INVALID_INTEGRATION_ID', 400, 'integrationId must be a valid UUID.');
    }
    const res = await pool.query(
      `SELECT *
         FROM partner_integrations
        WHERE id = $1 AND data_source = 'provider'
        LIMIT 1`,
      [integrationId.trim().toLowerCase()]
    );
    const row = res.rows[0];
    if (!row) {
      throw new PartnerIntegrationError('NOT_FOUND', 404, 'Partner integration not found.');
    }
    return formatIntegrationRow(row, env);
  }

  async function createIntegration({ payload, actor = null, requestIpHash = null } = {}) {
    const config = validateIntegrationConfig(payload, { isUpdate: false });
    const credentialStatus = inspectPartnerCredentialStatus(config, env);
    assertEnableGates(config, credentialStatus);

    const initialStatus = computeConfiguredStatus(config, credentialStatus);
    const capabilities = {
      hasMetadata: false,
      hasShowtimes: config.integrationMode !== 'manual_portal',
      hasBasePrice: true,
      hasConvenienceFee: false,
      hasTaxes: false,
      hasDeepLink: false,
      integrationMode: config.integrationMode,
      requiresManualReview: true,
    };

    try {
      return await withTransaction(async (client) => {
        const cinemaRef = await resolveProviderCinema(client, config.cinemaId);

        await client.query(
          `INSERT INTO provider_registry (
             provider_name, data_source, is_demo, display_name, capabilities,
             ttl_minutes, is_enabled, attribution_text, attribution_url
           )
           VALUES ($1, 'provider', FALSE, $2, $3::jsonb, $4, FALSE, $5, NULL)
           ON CONFLICT (provider_name) DO NOTHING`,
          [
            config.providerName,
            config.displayName,
            JSON.stringify(capabilities),
            config.pollIntervalMinutes,
            `Authorized partner data (${config.displayName}) — manual review required.`,
          ]
        );

        const insRes = await client.query(
          `INSERT INTO partner_integrations (
             provider_name, display_name, data_source, is_demo,
             cinema_id, city_id, integration_mode, base_url,
             auth_scheme, credential_env_var, auth_header_name,
             timeout_ms, max_requests_per_minute, poll_interval_minutes,
             commercial_agreement_verified, requires_manual_review, is_enabled,
             status, created_by_user_id, updated_by_user_id
           )
           VALUES (
             $1, $2, 'provider', FALSE,
             $3, $4, $5, $6,
             $7, $8, $9,
             $10, $11, $12,
             $13, TRUE, $14,
             $15, $16, $16
           )
           RETURNING *`,
          [
            config.providerName,
            config.displayName,
            cinemaRef.cinemaId,
            cinemaRef.cityId,
            config.integrationMode,
            config.baseUrl,
            config.authScheme,
            config.credentialEnvVar,
            config.authHeaderName,
            config.timeoutMs,
            config.maxRequestsPerMinute,
            config.pollIntervalMinutes,
            config.commercialAgreementVerified,
            config.isEnabled,
            initialStatus,
            actor?.id ?? null,
          ]
        );

        const created = formatIntegrationRow(insRes.rows[0], env);
        await recordAudit(client, {
          actor,
          action: 'partner_integration.created',
          targetType: 'partner_integration',
          targetId: created.id,
          newState: created,
          requestIpHash,
          metadata: { providerName: created.providerName },
        });
        return created;
      });
    } catch (err) {
      if (err?.code === '23505') {
        throw new PartnerIntegrationError(
          'INTEGRATION_ALREADY_EXISTS',
          409,
          `A partner integration for "${config.providerName}" already exists.`
        );
      }
      throw sanitizeDbError('Unable to create partner integration.', err);
    }
  }

  async function updateIntegration({ integrationId, payload, actor = null, requestIpHash = null } = {}) {
    if (typeof integrationId !== 'string' || !UUID_RE.test(integrationId.trim())) {
      throw new PartnerIntegrationError('INVALID_INTEGRATION_ID', 400, 'integrationId must be a valid UUID.');
    }
    const id = integrationId.trim().toLowerCase();

    try {
      return await withTransaction(async (client) => {
        const curRes = await client.query(
          `SELECT *
             FROM partner_integrations
            WHERE id = $1 AND data_source = 'provider'
            FOR UPDATE`,
          [id]
        );
        const existing = curRes.rows[0];
        if (!existing) {
          throw new PartnerIntegrationError('NOT_FOUND', 404, 'Partner integration not found.');
        }

        const prevFormatted = formatIntegrationRow(existing, env);
        const config = validateIntegrationConfig(payload, { isUpdate: true, existing });
        const credentialStatus = inspectPartnerCredentialStatus(config, env);
        assertEnableGates(config, credentialStatus);

        const cinemaRef = await resolveProviderCinema(client, config.cinemaId);
        const connectionChanged =
          config.baseUrl !== existing.base_url ||
          config.authScheme !== existing.auth_scheme ||
          config.credentialEnvVar !== existing.credential_env_var ||
          config.authHeaderName !== existing.auth_header_name ||
          config.integrationMode !== existing.integration_mode;

        const gatesMet = config.commercialAgreementVerified && credentialStatus.configured;
        const nextStatus =
          existing.status === 'disabled' && !config.isEnabled
            ? 'disabled'
            : !gatesMet
              ? 'unconfigured'
              : connectionChanged || existing.status === 'unconfigured' || existing.status === 'disabled'
                ? computeConfiguredStatus(config, credentialStatus)
                : existing.status;

        const updRes = await client.query(
          `UPDATE partner_integrations
              SET display_name = $2,
                  cinema_id = $3,
                  city_id = $4,
                  integration_mode = $5,
                  base_url = $6,
                  auth_scheme = $7,
                  credential_env_var = $8,
                  auth_header_name = $9,
                  timeout_ms = $10,
                  max_requests_per_minute = $11,
                  poll_interval_minutes = $12,
                  commercial_agreement_verified = $13,
                  is_enabled = $14,
                  status = $15,
                  disabled_reason = CASE WHEN $14 THEN NULL ELSE disabled_reason END,
                  updated_by_user_id = $16
            WHERE id = $1 AND data_source = 'provider'
            RETURNING *`,
          [
            id,
            config.displayName,
            cinemaRef.cinemaId,
            cinemaRef.cityId,
            config.integrationMode,
            config.baseUrl,
            config.authScheme,
            config.credentialEnvVar,
            config.authHeaderName,
            config.timeoutMs,
            config.maxRequestsPerMinute,
            config.pollIntervalMinutes,
            config.commercialAgreementVerified,
            config.isEnabled,
            nextStatus,
            actor?.id ?? null,
          ]
        );

        const updated = formatIntegrationRow(updRes.rows[0], env);
        await recordAudit(client, {
          actor,
          action: 'partner_integration.updated',
          targetType: 'partner_integration',
          targetId: updated.id,
          previousState: prevFormatted,
          newState: updated,
          requestIpHash,
          metadata: { providerName: updated.providerName, connectionChanged },
        });
        return updated;
      });
    } catch (err) {
      throw sanitizeDbError('Unable to update partner integration.', err);
    }
  }

  async function validateIntegrationConnection({
    integrationId,
    actor = null,
    requestIpHash = null,
  } = {}) {
    if (typeof integrationId !== 'string' || !UUID_RE.test(integrationId.trim())) {
      throw new PartnerIntegrationError('INVALID_INTEGRATION_ID', 400, 'integrationId must be a valid UUID.');
    }
    const id = integrationId.trim().toLowerCase();
    const nowIso = new Date(nowFn()).toISOString();

    try {
      return await withTransaction(async (client) => {
        const curRes = await client.query(
          `SELECT *
             FROM partner_integrations
            WHERE id = $1 AND data_source = 'provider'
            FOR UPDATE`,
          [id]
        );
        const row = curRes.rows[0];
        if (!row) {
          throw new PartnerIntegrationError('NOT_FOUND', 404, 'Partner integration not found.');
        }

        const prevFormatted = formatIntegrationRow(row, env);
        const credHandle = resolvePartnerCredentialHandle(row, env);

        let nextStatus = row.status;
        let nextFailures = Number(row.consecutive_failures ?? 0);
        let validationCode = 'OK';
        let validationMessage = 'Configuration checks passed.';
        let ok = false;

        if (row.status === 'disabled') {
          validationCode = 'INTEGRATION_DISABLED';
          validationMessage = 'Integration is disabled and cannot be validated until re-enabled.';
        } else if (!row.commercial_agreement_verified) {
          nextStatus = 'unconfigured';
          nextFailures = 0;
          validationCode = 'COMMERCIAL_AGREEMENT_UNVERIFIED';
          validationMessage =
            'Commercial authorization is not yet verified for this partner integration.';
        } else if (!credHandle.ok) {
          nextStatus = 'unconfigured';
          nextFailures += 1;
          validationCode = credHandle.status.code;
          validationMessage = 'Required server-side credentials are not configured.';
        } else if (row.integration_mode === 'manual_portal') {
          nextStatus = 'verified';
          nextFailures = 0;
          ok = true;
          validationCode = 'MANUAL_PORTAL_READY';
          validationMessage =
            'Manual partner portal configuration verified (no external API polling required).';
        } else if (typeof probeFn === 'function') {
          try {
            const probeResult = await probeFn({
              integration: prevFormatted,
              credentialHandle: credHandle,
              timeoutMs: Number(row.timeout_ms),
            });
            if (probeResult?.ok === true) {
              nextStatus = 'verified';
              nextFailures = 0;
              ok = true;
              validationCode = probeResult.code ?? 'PROBE_SUCCEEDED';
              validationMessage = credHandle.redact(
                probeResult.message ?? 'Authorized partner connectivity probe succeeded.'
              );
            } else {
              nextFailures += 1;
              nextStatus = nextFailures >= 3 ? 'error' : 'degraded';
              validationCode = String(probeResult?.code ?? 'PROBE_FAILED').slice(0, 80);
              validationMessage = credHandle.redact(
                probeResult?.message ?? 'Partner connectivity probe failed.'
              );
            }
          } catch (probeErr) {
            nextFailures += 1;
            nextStatus = nextFailures >= 3 ? 'error' : 'degraded';
            validationCode = String(probeErr?.code ?? 'PROBE_ERROR').slice(0, 80);
            validationMessage = credHandle.redact(
              probeErr?.message ?? 'Partner connectivity probe threw an error.'
            );
          }
        } else {
          // Honest default: never fabricate live connectivity without a registered connector.
          nextStatus = 'configured';
          nextFailures = 0;
          validationCode = 'NO_LIVE_CONNECTOR_REGISTERED';
          validationMessage =
            'Config and server-side credentials are valid, but no authorized live connector is registered for this provider yet.';
        }

        const safeErrorCode = ok ? null : validationCode;
        const safeErrorMessage = ok ? null : redactPartnerErrorMessage(validationMessage);

        const updRes = await client.query(
          `UPDATE partner_integrations
              SET status = $2,
                  last_validated_at = $3::timestamptz,
                  consecutive_failures = $4,
                  last_error_code = $5,
                  last_error_message = $6,
                  updated_by_user_id = $7
            WHERE id = $1 AND data_source = 'provider'
            RETURNING *`,
          [
            id,
            nextStatus,
            nowIso,
            nextFailures,
            safeErrorCode,
            safeErrorMessage,
            actor?.id ?? null,
          ]
        );

        const updated = formatIntegrationRow(updRes.rows[0], env);
        await recordAudit(client, {
          actor,
          action: 'partner_integration.validated',
          targetType: 'partner_integration',
          targetId: updated.id,
          previousState: prevFormatted,
          newState: updated,
          requestIpHash,
          metadata: {
            providerName: updated.providerName,
            validationCode,
            ok,
          },
        });

        return {
          ok,
          code: validationCode,
          message: validationMessage,
          integration: updated,
        };
      });
    } catch (err) {
      throw sanitizeDbError('Unable to validate partner integration.', err);
    }
  }

  async function disableIntegration({
    integrationId,
    reason = null,
    actor = null,
    requestIpHash = null,
  } = {}) {
    if (typeof integrationId !== 'string' || !UUID_RE.test(integrationId.trim())) {
      throw new PartnerIntegrationError('INVALID_INTEGRATION_ID', 400, 'integrationId must be a valid UUID.');
    }
    const id = integrationId.trim().toLowerCase();
    try {
      return await withTransaction(async (client) => {
        const curRes = await client.query(
          `SELECT *
             FROM partner_integrations
            WHERE id = $1 AND data_source = 'provider'
            FOR UPDATE`,
          [id]
        );
        const existing = curRes.rows[0];
        if (!existing) {
          throw new PartnerIntegrationError('NOT_FOUND', 404, 'Partner integration not found.');
        }
        const prevFormatted = formatIntegrationRow(existing, env);
        const credHandle = resolvePartnerCredentialHandle(existing, env);
        const safeReason =
          typeof reason === 'string' && reason.trim()
            ? credHandle.redact(reason.trim()).slice(0, 300)
            : 'Disabled by administrator.';

        const updRes = await client.query(
          `UPDATE partner_integrations
              SET is_enabled = FALSE,
                  status = 'disabled',
                  disabled_reason = $2,
                  updated_by_user_id = $3
            WHERE id = $1 AND data_source = 'provider'
            RETURNING *`,
          [id, safeReason, actor?.id ?? null]
        );

        await client.query(
          `UPDATE provider_registry
              SET is_enabled = FALSE
            WHERE provider_name = $1 AND data_source = 'provider'`,
          [existing.provider_name]
        );

        const updated = formatIntegrationRow(updRes.rows[0], env);
        await recordAudit(client, {
          actor,
          action: 'partner_integration.disabled',
          targetType: 'partner_integration',
          targetId: updated.id,
          previousState: prevFormatted,
          newState: updated,
          requestIpHash,
          metadata: { providerName: updated.providerName, reason: safeReason },
        });
        return updated;
      });
    } catch (err) {
      throw sanitizeDbError('Unable to disable partner integration.', err);
    }
  }

  async function recordIntegrationSyncOutcome({
    integrationId,
    ok,
    errorCode = null,
    errorMessage = null,
  } = {}) {
    if (typeof integrationId !== 'string' || !UUID_RE.test(integrationId.trim())) {
      throw new PartnerIntegrationError('INVALID_INTEGRATION_ID', 400, 'integrationId must be a valid UUID.');
    }
    const id = integrationId.trim().toLowerCase();
    const nowIso = new Date(nowFn()).toISOString();

    return withTransaction(async (client) => {
      const curRes = await client.query(
        `SELECT *
           FROM partner_integrations
          WHERE id = $1 AND data_source = 'provider'
          FOR UPDATE`,
        [id]
      );
      const existing = curRes.rows[0];
      if (!existing) {
        throw new PartnerIntegrationError('NOT_FOUND', 404, 'Partner integration not found.');
      }

      const credHandle = resolvePartnerCredentialHandle(existing, env);
      const nextFailures = ok ? 0 : Number(existing.consecutive_failures ?? 0) + 1;
      const nextStatus =
        existing.status === 'disabled'
          ? 'disabled'
          : ok
            ? 'verified'
            : nextFailures >= 3
              ? 'error'
              : 'degraded';
      const safeErrCode = ok ? null : String(errorCode ?? 'SYNC_ERROR').slice(0, 80);
      const safeErrMsg = ok
        ? null
        : credHandle.redact(errorMessage ?? 'Partner sync run failed.');

      const updRes = await client.query(
        `UPDATE partner_integrations
            SET status = $2,
                last_sync_at = $3::timestamptz,
                consecutive_failures = $4,
                last_error_code = $5,
                last_error_message = $6
          WHERE id = $1 AND data_source = 'provider'
          RETURNING *`,
        [id, nextStatus, nowIso, nextFailures, safeErrCode, safeErrMsg]
      );

      return formatIntegrationRow(updRes.rows[0], env);
    });
  }

  return Object.freeze({
    listIntegrations,
    getIntegrationById,
    createIntegration,
    updateIntegration,
    validateIntegrationConnection,
    disableIntegration,
    recordIntegrationSyncOutcome,
  });
}
