/**
 * Automated tests for CineCompare Phase 8A: Authorized Cinema Partner Integration Layer.
 * Tests server-side credential namespace security, secret redaction, SSRF/HTTPS base URL
 * validation, Migration 010 constraints, service lifecycle with real transaction ROLLBACK,
 * honest NO_LIVE_CONNECTOR_REGISTERED behavior, probe success/degraded/error tracking,
 * strict admin-only RBAC on proxy endpoints, rate limiting, CORS, and zero secret leaks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAuditLogService } from '../server/auth/auditLog.mjs';
import { createAdminAuthService } from '../server/auth/sessionService.mjs';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';
import {
  CredentialConfigError,
  inspectPartnerCredentialStatus,
  redactPartnerErrorMessage,
  resolvePartnerCredentialHandle,
  validateAuthHeaderName,
  validatePartnerCredentialEnvVar,
} from '../server/partners/credentials.mjs';
import {
  createPartnerIntegrationService,
  PartnerIntegrationError,
  validateIntegrationConfig,
  validatePartnerBaseUrl,
} from '../server/partners/integrationService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const TEST_SECRET = 'TEST_PARTNER_SECRET_DO_NOT_LEAK_9f8e7d';
const TEST_ENV_VAR = 'CINECOMPARE_PARTNER_ACME_API_KEY';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function assertThrowsCode(fn, expectedCode, label, errors) {
  try {
    fn();
    errors.push(`${label}: expected error code ${expectedCode}, but did not throw`);
  } catch (err) {
    if (err?.code !== expectedCode) {
      errors.push(`${label}: expected code ${expectedCode}, got ${err?.code ?? err?.message}`);
    }
  }
}

async function assertRejectsCode(fn, expectedCode, label, errors) {
  try {
    await fn();
    errors.push(`${label}: expected rejection code ${expectedCode}, but resolved`);
  } catch (err) {
    if (err?.code !== expectedCode) {
      errors.push(`${label}: expected code ${expectedCode}, got ${err?.code ?? err?.message}`);
    }
  }
}

function cloneState(state) {
  return {
    adminUsers: structuredClone(state.adminUsers),
    adminSessions: structuredClone(state.adminSessions),
    auditLogs: structuredClone(state.auditLogs),
    providerRegistry: structuredClone(state.providerRegistry),
    cinemas: structuredClone(state.cinemas),
    partnerIntegrations: structuredClone(state.partnerIntegrations),
  };
}

function createInMemoryIntegrationDb({ failNextAudit = false } = {}) {
  let state = {
    adminUsers: [],
    adminSessions: [],
    auditLogs: [],
    providerRegistry: [],
    cinemas: [],
    partnerIntegrations: [],
  };
  let txSnapshot = null;
  let shouldFailAudit = failNextAudit;

  const exec = async (sql, params = []) => {
    const text = String(sql).trim();
    const nowIso = new Date().toISOString();

    if (/^BEGIN$/i.test(text)) {
      txSnapshot = cloneState(state);
      return { rows: [], rowCount: 0 };
    }
    if (/^COMMIT$/i.test(text)) {
      txSnapshot = null;
      return { rows: [], rowCount: 0 };
    }
    if (/^ROLLBACK$/i.test(text)) {
      if (txSnapshot) {
        state = txSnapshot;
        txSnapshot = null;
      }
      return { rows: [], rowCount: 0 };
    }

    // admin_users
    if (/INSERT INTO admin_users/i.test(text)) {
      const row = {
        id: crypto.randomUUID(),
        email: params[0],
        display_name: params[1],
        password_hash: params[2],
        role: params[3],
        is_active: params[4] ?? true,
        failed_login_attempts: 0,
        locked_until: null,
        last_login_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.adminUsers.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (/FROM admin_users/i.test(text) && /WHERE (?:lower\(email\)|email) = \$1/i.test(text)) {
      const email = String(params[0]).toLowerCase();
      const row = state.adminUsers.find((u) => u.email.toLowerCase() === email);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (/UPDATE admin_users/i.test(text) && /last_login_at/i.test(text)) {
      const user = state.adminUsers.find((u) => u.id === params[0]);
      if (user) {
        user.failed_login_attempts = 0;
        user.locked_until = null;
        user.last_login_at = params[1];
      }
      return { rows: [], rowCount: user ? 1 : 0 };
    }

    // admin_sessions
    if (/INSERT INTO admin_sessions/i.test(text)) {
      const row = {
        id: crypto.randomUUID(),
        user_id: params[0],
        token_hash: params[1],
        expires_at: params[2],
        revoked_at: null,
        created_at: params[3] ?? nowIso,
        last_seen_at: params[3] ?? nowIso,
        created_ip_hash: params[4] ?? null,
        user_agent: params[5] ?? null,
      };
      state.adminSessions.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (/FROM admin_sessions (?:AS )?s/i.test(text) && /JOIN admin_users (?:AS )?u/i.test(text)) {
      const sess = state.adminSessions.find((s) => s.token_hash === params[0]);
      if (!sess) return { rows: [], rowCount: 0 };
      const user = state.adminUsers.find((u) => u.id === sess.user_id);
      if (!user) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            session_id: sess.id,
            user_id: user.id,
            expires_at: sess.expires_at,
            revoked_at: sess.revoked_at,
            last_seen_at: sess.last_seen_at,
            email: user.email,
            display_name: user.display_name,
            role: user.role,
            is_active: user.is_active,
          },
        ],
        rowCount: 1,
      };
    }
    if (/UPDATE admin_sessions[\s\S]*SET last_seen_at/i.test(text)) {
      const sess = state.adminSessions.find((s) => s.id === params[0]);
      if (sess) sess.last_seen_at = params[1];
      return { rows: [], rowCount: sess ? 1 : 0 };
    }

    // admin_audit_logs
    if (/INSERT INTO admin_audit_logs/i.test(text)) {
      if (shouldFailAudit) {
        shouldFailAudit = false;
        throw new Error(`simulated audit write failure containing ${TEST_SECRET}`);
      }
      const row = {
        id: crypto.randomUUID(),
        actor_user_id: params[0],
        actor_email: params[1],
        actor_role: params[2],
        action: params[3],
        target_type: params[4],
        target_id: params[5],
        previous_state: params[6] ? JSON.parse(params[6]) : null,
        new_state: params[7] ? JSON.parse(params[7]) : null,
        request_ip_hash: params[8],
        metadata: params[9] ? JSON.parse(params[9]) : {},
        created_at: nowIso,
      };
      state.auditLogs.push(row);
      return { rows: [row], rowCount: 1 };
    }

    // cinemas
    if (/SELECT id, city_id, data_source[\s\S]*FROM cinemas/i.test(text)) {
      const row = state.cinemas.find(
        (c) => c.id === params[0] && c.data_source === 'provider'
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // provider_registry
    if (/INSERT INTO provider_registry/i.test(text)) {
      const existing = state.providerRegistry.find((p) => p.provider_name === params[0]);
      if (!existing) {
        state.providerRegistry.push({
          provider_name: params[0],
          data_source: 'provider',
          is_demo: false,
          display_name: params[1],
          capabilities: JSON.parse(params[2]),
          ttl_minutes: params[3],
          is_enabled: false,
          attribution_text: params[4],
          attribution_url: null,
        });
      }
      return { rows: [], rowCount: existing ? 0 : 1 };
    }
    if (/UPDATE provider_registry[\s\S]*SET is_enabled = FALSE/i.test(text)) {
      const entry = state.providerRegistry.find(
        (p) => p.provider_name === params[0] && p.data_source === 'provider'
      );
      if (entry) entry.is_enabled = false;
      return { rows: [], rowCount: entry ? 1 : 0 };
    }

    // partner_integrations
    if (/INSERT INTO partner_integrations/i.test(text)) {
      const dup = state.partnerIntegrations.find(
        (r) => r.provider_name === params[0] && r.data_source === 'provider'
      );
      if (dup) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      const row = {
        id: crypto.randomUUID(),
        provider_name: params[0],
        display_name: params[1],
        data_source: 'provider',
        is_demo: false,
        cinema_id: params[2],
        city_id: params[3],
        integration_mode: params[4],
        base_url: params[5],
        auth_scheme: params[6],
        credential_env_var: params[7],
        auth_header_name: params[8],
        timeout_ms: params[9],
        max_requests_per_minute: params[10],
        poll_interval_minutes: params[11],
        commercial_agreement_verified: params[12],
        requires_manual_review: true,
        is_enabled: params[13],
        status: params[14],
        last_validated_at: null,
        last_sync_at: null,
        consecutive_failures: 0,
        last_error_code: null,
        last_error_message: null,
        disabled_reason: null,
        created_by_user_id: params[15],
        updated_by_user_id: params[15],
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.partnerIntegrations.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/FROM partner_integrations/i.test(text) && /WHERE id = \$1/i.test(text)) {
      const row = state.partnerIntegrations.find(
        (r) => r.id === params[0] && r.data_source === 'provider'
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (/FROM partner_integrations/i.test(text) && /ORDER BY updated_at DESC/i.test(text)) {
      let rows = state.partnerIntegrations.filter((r) => r.data_source === 'provider');
      if (/AND status = \$1/i.test(text)) {
        rows = rows.filter((r) => r.status === params[0]);
      }
      const limit = Number(params[params.length - 1] ?? 50);
      return { rows: rows.slice(0, limit).map((r) => ({ ...r })), rowCount: rows.length };
    }
    if (/UPDATE partner_integrations[\s\S]*SET display_name = \$2/i.test(text)) {
      const row = state.partnerIntegrations.find(
        (r) => r.id === params[0] && r.data_source === 'provider'
      );
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, {
        display_name: params[1],
        cinema_id: params[2],
        city_id: params[3],
        integration_mode: params[4],
        base_url: params[5],
        auth_scheme: params[6],
        credential_env_var: params[7],
        auth_header_name: params[8],
        timeout_ms: params[9],
        max_requests_per_minute: params[10],
        poll_interval_minutes: params[11],
        commercial_agreement_verified: params[12],
        is_enabled: params[13],
        status: params[14],
        disabled_reason: params[13] ? null : row.disabled_reason,
        updated_by_user_id: params[15],
        updated_at: nowIso,
      });
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/UPDATE partner_integrations[\s\S]*last_validated_at = \$3/i.test(text)) {
      const row = state.partnerIntegrations.find(
        (r) => r.id === params[0] && r.data_source === 'provider'
      );
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, {
        status: params[1],
        last_validated_at: params[2],
        consecutive_failures: params[3],
        last_error_code: params[4],
        last_error_message: params[5],
        updated_by_user_id: params[6],
        updated_at: nowIso,
      });
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/UPDATE partner_integrations[\s\S]*disabled_reason = \$2/i.test(text)) {
      const row = state.partnerIntegrations.find(
        (r) => r.id === params[0] && r.data_source === 'provider'
      );
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, {
        is_enabled: false,
        status: 'disabled',
        disabled_reason: params[1],
        updated_by_user_id: params[2],
        updated_at: nowIso,
      });
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/UPDATE partner_integrations[\s\S]*last_sync_at = \$3/i.test(text)) {
      const row = state.partnerIntegrations.find(
        (r) => r.id === params[0] && r.data_source === 'provider'
      );
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, {
        status: params[1],
        last_sync_at: params[2],
        consecutive_failures: params[3],
        last_error_code: params[4],
        last_error_message: params[5],
        updated_at: nowIso,
      });
      return { rows: [{ ...row }], rowCount: 1 };
    }

    throw new Error(`Unhandled mock SQL: ${text.slice(0, 140)}`);
  };

  const client = {
    query: exec,
    release() {},
  };

  return {
    get state() {
      return state;
    },
    pool: {
      query: exec,
      async connect() {
        return client;
      },
      async end() {},
    },
    triggerAuditFailure() {
      shouldFailAudit = true;
    },
  };
}

function callProxy(proxy, method, urlPath, { headers = {}, rawBody = null, body = null } = {}) {
  return new Promise((resolve) => {
    const payload = rawBody !== null ? rawBody : body !== null ? JSON.stringify(body) : null;
    const req = payload ? Readable.from([Buffer.from(payload, 'utf8')]) : Readable.from([]);
    req.method = method;
    req.url = urlPath;
    req.headers = Object.fromEntries(
      Object.entries({
        ...(body !== null && rawBody === null ? { 'content-type': 'application/json' } : {}),
        ...headers,
      }).map(([k, v]) => [k.toLowerCase(), String(v)])
    );
    req.socket = { remoteAddress: '127.0.0.1' };

    let statusCode = 200;
    let resHeaders = {};
    let chunks = '';
    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(chunk) {
        if (chunk) chunks += chunk;
        resolve({ statusCode, headers: resHeaders, body: chunks });
      },
    };
    proxy.emit('request', req, res);
  });
}

async function runTests() {
  const results = [];
  const errors = [];

  // 1. Credential env-var validation & zero-leak handle
  {
    assert(
      validatePartnerCredentialEnvVar(TEST_ENV_VAR) === TEST_ENV_VAR,
      'Valid CINECOMPARE_PARTNER_* env var should pass',
      errors
    );
    assert(validatePartnerCredentialEnvVar(null) === null, 'Null env var should pass', errors);
    assertThrowsCode(
      () => validatePartnerCredentialEnvVar('VITE_PARTNER_API_KEY'),
      'FORBIDDEN_CREDENTIAL_ENV_VAR',
      'VITE_ env var',
      errors
    );
    for (const bad of [
      'DATABASE_URL',
      'PGPASSWORD',
      'TMDB_API_READ_TOKEN',
      'CINECOMPARE_AUTH_IP_HASH_SALT',
      'CINECOMPARE_REVIEW_ADMIN_TOKEN',
      'cinecompare_partner_lower',
      'PARTNER_KEY',
      'CINECOMPARE_PARTNER_A',
    ]) {
      assertThrowsCode(
        () => validatePartnerCredentialEnvVar(bad),
        'INVALID_CREDENTIAL_ENV_VAR',
        `Reject ${bad}`,
        errors
      );
    }

    assert(
      validateAuthHeaderName('X-Partner-Key', 'api_key_header_env') === 'X-Partner-Key',
      'Valid custom API key header should pass',
      errors
    );
    assertThrowsCode(
      () => validateAuthHeaderName('Host', 'api_key_header_env'),
      'FORBIDDEN_AUTH_HEADER',
      'Host header blocked',
      errors
    );
    assertThrowsCode(
      () => validateAuthHeaderName('Cookie', 'api_key_header_env'),
      'FORBIDDEN_AUTH_HEADER',
      'Cookie header blocked',
      errors
    );
    assertThrowsCode(
      () => validateAuthHeaderName(null, 'api_key_header_env'),
      'MISSING_AUTH_HEADER',
      'Missing header for api_key_header_env',
      errors
    );
    assertThrowsCode(
      () => validateAuthHeaderName('X-Key', 'bearer_env'),
      'UNEXPECTED_AUTH_HEADER',
      'Header disallowed for bearer_env',
      errors
    );

    const envWithSecret = { [TEST_ENV_VAR]: TEST_SECRET };
    const statusOk = inspectPartnerCredentialStatus(
      { authScheme: 'bearer_env', credentialEnvVar: TEST_ENV_VAR },
      envWithSecret
    );
    assert(statusOk.configured === true && !JSON.stringify(statusOk).includes(TEST_SECRET), 'Credential status must never expose secret', errors);

    const statusMissing = inspectPartnerCredentialStatus(
      { authScheme: 'bearer_env', credentialEnvVar: TEST_ENV_VAR },
      {}
    );
    assert(
      statusMissing.configured === false && statusMissing.code === 'MISSING_ENV_SECRET',
      'Missing env secret must report configured=false',
      errors
    );

    const handle = resolvePartnerCredentialHandle(
      { authScheme: 'bearer_env', credentialEnvVar: TEST_ENV_VAR },
      envWithSecret
    );
    assert(handle.ok === true && !JSON.stringify(handle).includes(TEST_SECRET), 'Serialized handle must never contain secret', errors);
    assert(handle.buildHeaders().Authorization === `Bearer ${TEST_SECRET}`, 'Bearer header built server-side', errors);

    const hmacHandle = resolvePartnerCredentialHandle(
      { authScheme: 'hmac_sha256_env', credentialEnvVar: TEST_ENV_VAR },
      envWithSecret
    );
    const hmacHeaders = hmacHandle.buildHeaders({ payload: '{"ping":1}', timestamp: '1700000000' });
    assert(
      hmacHeaders['X-CineCompare-Timestamp'] === '1700000000' &&
        /^sha256=[0-9a-f]{64}$/.test(hmacHeaders['X-CineCompare-Signature']),
      'HMAC signature header format invalid',
      errors
    );

    const redacted = redactPartnerErrorMessage(`Upstream failed with ${TEST_SECRET}`, [TEST_SECRET]);
    assert(!redacted.includes(TEST_SECRET) && redacted.includes('[REDACTED]'), 'Secret must be redacted from error messages', errors);

    results.push('Credential namespace guard, header restrictions, HMAC & zero-leak handles');
  }

  // 2. HTTPS + SSRF base URL validation & config validation
  {
    assert(
      validatePartnerBaseUrl('https://partner-api.example.com/v1/') ===
        'https://partner-api.example.com/v1',
      'Valid HTTPS partner URL should normalize without trailing slash',
      errors
    );
    for (const badUrl of [
      'http://partner-api.example.com/v1',
      'javascript:alert(1)',
      'https://user:pass@partner-api.example.com/v1',
      'https://partner-api.example.com/v1?key=abc',
      'https://partner-api.example.com/v1#frag',
    ]) {
      assertThrowsCode(
        () => validatePartnerBaseUrl(badUrl),
        'INVALID_BASE_URL',
        `Reject URL ${badUrl}`,
        errors
      );
    }
    for (const ssrfUrl of [
      'https://localhost/api',
      'https://sub.localhost/api',
      'https://cinema.local/api',
      'https://internal.service.internal/api',
      'https://127.0.0.1/api',
      'https://10.0.0.5/api',
      'https://172.16.0.1/api',
      'https://192.168.1.10/api',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/api',
      'https://[::1]/api',
      'https://[fc00::1]/api',
      'https://[fe80::1]/api',
      'https://[::ffff:127.0.0.1]/api',
    ]) {
      assertThrowsCode(
        () => validatePartnerBaseUrl(ssrfUrl),
        'FORBIDDEN_BASE_URL_HOST',
        `SSRF block ${ssrfUrl}`,
        errors
      );
    }

    assertThrowsCode(
      () => validateIntegrationConfig({ providerName: 'demo', displayName: 'X', integrationMode: 'manual_portal' }),
      'RESERVED_PROVIDER_NAME',
      'Reserved demo provider name',
      errors
    );
    assertThrowsCode(
      () => validateIntegrationConfig({ providerName: 'tmdb', displayName: 'X', integrationMode: 'manual_portal' }),
      'RESERVED_PROVIDER_NAME',
      'Reserved tmdb provider name',
      errors
    );
    assertThrowsCode(
      () =>
        validateIntegrationConfig({
          providerName: 'acme-cinema',
          displayName: 'Acme',
          integrationMode: 'manual_portal',
          apiKey: TEST_SECRET,
        }),
      'RAW_SECRET_NOT_ALLOWED',
      'Reject raw secret field',
      errors
    );
    assertThrowsCode(
      () =>
        validateIntegrationConfig({
          providerName: 'acme-cinema',
          displayName: 'Acme',
          integrationMode: 'manual_portal',
          requiresManualReview: false,
        }),
      'MANUAL_REVIEW_REQUIRED',
      'Cannot bypass manual review',
      errors
    );
    assertThrowsCode(
      () =>
        validateIntegrationConfig({
          providerName: 'acme-cinema',
          displayName: 'Acme',
          integrationMode: 'pull_api',
          baseUrl: 'https://partner-api.example.com/v1',
          timeoutMs: 500,
        }),
      'INVALID_FIELD',
      'timeoutMs lower bound',
      errors
    );
    assertThrowsCode(
      () =>
        validateIntegrationConfig({
          providerName: 'acme-cinema',
          displayName: 'Acme',
          integrationMode: 'pull_api',
        }),
      'MISSING_BASE_URL',
      'pull_api requires baseUrl',
      errors
    );

    results.push('HTTPS, SSRF host blocking & strict config validation');
  }

  // 3. Service lifecycle, honesty rules, rollback & status transitions
  {
    const db = createInMemoryIntegrationDb();
    const providerCinemaId = crypto.randomUUID();
    const demoCinemaId = crypto.randomUUID();
    db.state.cinemas.push(
      { id: providerCinemaId, city_id: crypto.randomUUID(), data_source: 'provider' },
      { id: demoCinemaId, city_id: crypto.randomUUID(), data_source: 'demo' }
    );

    const auditLog = createAuditLogService({ pool: db.pool });
    const actor = { id: crypto.randomUUID(), email: 'admin@cinecompare.test', role: 'admin' };
    let probeBehavior = 'ok';
    const serviceWithProbe = createPartnerIntegrationService({
      pool: db.pool,
      auditLog,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      probeFn: async () => {
        if (probeBehavior === 'ok') return { ok: true, code: 'PING_OK', message: 'Connected' };
        if (probeBehavior === 'fail_secret') {
          throw new Error(`Probe failed with token ${TEST_SECRET}`);
        }
        return { ok: false, code: 'HTTP_503', message: 'Temporary outage' };
      },
    });

    // Demo cinema cannot be linked
    await assertRejectsCode(
      () =>
        serviceWithProbe.createIntegration({
          payload: {
            providerName: 'demo-link-attempt',
            displayName: 'Bad Link',
            integrationMode: 'manual_portal',
            cinemaId: demoCinemaId,
          },
          actor,
        }),
      'CINEMA_NOT_FOUND',
      'Demo cinema blocked',
      errors
    );

    // Cannot enable without commercialAgreementVerified
    await assertRejectsCode(
      () =>
        serviceWithProbe.createIntegration({
          payload: {
            providerName: 'acme-cinema',
            displayName: 'Acme Cinema',
            integrationMode: 'pull_api',
            baseUrl: 'https://partner-api.example.com/v1',
            authScheme: 'bearer_env',
            credentialEnvVar: TEST_ENV_VAR,
            commercialAgreementVerified: false,
            isEnabled: true,
          },
          actor,
        }),
      'COMMERCIAL_AGREEMENT_REQUIRED',
      'Enable blocked without agreement',
      errors
    );

    // Create valid pull_api integration (disabled initially, agreement not verified -> unconfigured)
    const created = await serviceWithProbe.createIntegration({
      payload: {
        providerName: 'acme-cinema',
        displayName: 'Acme Cinema',
        cinemaId: providerCinemaId,
        integrationMode: 'pull_api',
        baseUrl: 'https://partner-api.example.com/v1',
        authScheme: 'bearer_env',
        credentialEnvVar: TEST_ENV_VAR,
        commercialAgreementVerified: false,
        isEnabled: false,
      },
      actor,
    });
    assert(created.status === 'unconfigured' && created.requiresManualReview === true, 'Initial status should be unconfigured with manual review enforced', errors);
    assert(created.isDemo === false && created.dataSource === 'provider', 'Integration must stay provider-scoped', errors);
    assert(!JSON.stringify(created).includes(TEST_SECRET), 'Created record must never leak secret', errors);

    // Duplicate provider integration returns 409
    await assertRejectsCode(
      () =>
        serviceWithProbe.createIntegration({
          payload: {
            providerName: 'acme-cinema',
            displayName: 'Acme Dup',
            integrationMode: 'manual_portal',
          },
          actor,
        }),
      'INTEGRATION_ALREADY_EXISTS',
      'Duplicate provider integration',
      errors
    );

    // Validate before agreement -> stays unconfigured
    const unverifiedVal = await serviceWithProbe.validateIntegrationConnection({
      integrationId: created.id,
      actor,
    });
    assert(
      unverifiedVal.ok === false && unverifiedVal.code === 'COMMERCIAL_AGREEMENT_UNVERIFIED',
      'Unverified agreement validation should fail honestly',
      errors
    );

    // Update to verify agreement -> configured
    const configured = await serviceWithProbe.updateIntegration({
      integrationId: created.id,
      payload: { commercialAgreementVerified: true, isEnabled: true },
      actor,
    });
    assert(configured.status === 'configured' && configured.isEnabled === true, 'Agreement verification enables configured status', errors);

    // Validate with NO probe registered -> honest NO_LIVE_CONNECTOR_REGISTERED (never fake live!)
    const noProbeService = createPartnerIntegrationService({
      pool: db.pool,
      auditLog,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      probeFn: null,
    });
    const honestRes = await noProbeService.validateIntegrationConnection({
      integrationId: created.id,
      actor,
    });
    assert(
      honestRes.ok === false &&
        honestRes.code === 'NO_LIVE_CONNECTOR_REGISTERED' &&
        honestRes.integration.status === 'configured',
      'No registered connector must never report live verified',
      errors
    );

    // Probe success -> verified
    probeBehavior = 'ok';
    const okRes = await serviceWithProbe.validateIntegrationConnection({
      integrationId: created.id,
      actor,
    });
    assert(okRes.ok === true && okRes.integration.status === 'verified', 'Successful probe sets verified', errors);

    // Probe failures: 1st & 2nd -> degraded (with secret redacted), 3rd -> error
    probeBehavior = 'fail_secret';
    const f1 = await serviceWithProbe.validateIntegrationConnection({ integrationId: created.id, actor });
    const f2 = await serviceWithProbe.validateIntegrationConnection({ integrationId: created.id, actor });
    const f3 = await serviceWithProbe.validateIntegrationConnection({ integrationId: created.id, actor });
    assert(
      f1.integration.status === 'degraded' &&
        f2.integration.status === 'degraded' &&
        f3.integration.status === 'error' &&
        f3.integration.consecutiveFailures === 3,
      'Failure escalation degraded -> degraded -> error expected',
      errors
    );
    assert(
      !f1.message.includes(TEST_SECRET) && !String(f1.integration.lastErrorMessage).includes(TEST_SECRET),
      'Probe error message must redact secrets',
      errors
    );

    // Revoking commercial agreement resets verified/error -> unconfigured
    const revoked = await serviceWithProbe.updateIntegration({
      integrationId: created.id,
      payload: { commercialAgreementVerified: false, isEnabled: false },
      actor,
    });
    assert(revoked.status === 'unconfigured', 'Revoking agreement must reset status to unconfigured', errors);

    // Disable integration & sync registry
    const disabled = await serviceWithProbe.disableIntegration({
      integrationId: created.id,
      reason: `Rotated key ${TEST_SECRET}`,
      actor,
    });
    assert(disabled.status === 'disabled' && disabled.isEnabled === false, 'Disable sets status=disabled', errors);
    assert(
      db.state.providerRegistry.find((p) => p.provider_name === 'acme-cinema')?.is_enabled === false,
      'Disabling integration must also disable provider_registry entry',
      errors
    );
    assert(
      !JSON.stringify(db.state.auditLogs).includes(TEST_SECRET),
      'Audit logs must never contain raw secret values',
      errors
    );

    // Audit failure must ROLLBACK integration creation atomically
    db.triggerAuditFailure();
    const countBefore = db.state.partnerIntegrations.length;
    await assertRejectsCode(
      () =>
        serviceWithProbe.createIntegration({
          payload: {
            providerName: 'rollback-cinema',
            displayName: 'Rollback Cinema',
            integrationMode: 'manual_portal',
          },
          actor,
        }),
      'INTEGRATION_DB_ERROR',
      'Audit failure sanitized error',
      errors
    );
    assert(
      db.state.partnerIntegrations.length === countBefore,
      'Failed audit write must roll back partner_integrations insert',
      errors
    );

    // Missing credentials block enabling
    const missingEnvService = createPartnerIntegrationService({
      pool: db.pool,
      auditLog,
      env: {},
    });
    await assertRejectsCode(
      () =>
        missingEnvService.createIntegration({
          payload: {
            providerName: 'no-secret-cinema',
            displayName: 'No Secret',
            integrationMode: 'pull_api',
            baseUrl: 'https://partner-api.example.com/v1',
            authScheme: 'bearer_env',
            credentialEnvVar: TEST_ENV_VAR,
            commercialAgreementVerified: true,
            isEnabled: true,
          },
          actor,
        }),
      'CREDENTIALS_NOT_CONFIGURED',
      'Enable blocked when env secret missing',
      errors
    );

    // Sync outcome hook tracks healthy -> degraded -> error and redacts secrets for configured integrations
    const manual = await serviceWithProbe.createIntegration({
      payload: {
        providerName: 'manual-gurugram',
        displayName: 'Manual Gurugram Pilot',
        integrationMode: 'manual_portal',
        commercialAgreementVerified: true,
      },
      actor,
    });
    const mVal = await serviceWithProbe.validateIntegrationConnection({
      integrationId: manual.id,
      actor,
    });
    assert(mVal.ok === true && mVal.integration.status === 'verified', 'manual_portal verifies cleanly', errors);

    const apiSyncInt = await serviceWithProbe.createIntegration({
      payload: {
        providerName: 'sync-outcome-cinema',
        displayName: 'Sync Outcome Cinema',
        integrationMode: 'pull_api',
        baseUrl: 'https://sync-partner.example.com/v1',
        authScheme: 'bearer_env',
        credentialEnvVar: TEST_ENV_VAR,
        commercialAgreementVerified: true,
        isEnabled: true,
      },
      actor,
    });
    const outFail = await serviceWithProbe.recordIntegrationSyncOutcome({
      integrationId: apiSyncInt.id,
      ok: false,
      errorCode: 'TIMEOUT',
      errorMessage: `Timed out with ${TEST_SECRET}`,
    });
    assert(
      outFail.status === 'degraded' &&
        !String(outFail.lastErrorMessage).includes(TEST_SECRET),
      'Sync outcome hook tracks degraded & redacts secret',
      errors
    );

    results.push('Service lifecycle, honest connector check, rollback, escalation & redaction');
  }

  // 4. Proxy HTTP endpoints: 501, 401, RBAC 403, admin CRUD, 400/413/415/429, origin guard
  {
    const unconfiguredProxy = createProxyServer({ autoConnectDb: false });
    const unconfRes = await callProxy(unconfiguredProxy, 'GET', '/api/admin/partner-integrations');
    assert(unconfRes.statusCode === 501, `Expected 501 when unconfigured, got ${unconfRes.statusCode}`, errors);

    const db = createInMemoryIntegrationDb();
    const auditLog = createAuditLogService({ pool: db.pool });
    const authService = createAdminAuthService({ pool: db.pool, auditLog, ipHashSalt: 'test-salt' });
    const partnerIntegrationService = createPartnerIntegrationService({
      pool: db.pool,
      auditLog,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
    });

    const password = 'StrongTestPassword!99';
    await authService.createAdminUser({ email: 'admin@test.local', displayName: 'Admin', password, role: 'admin' });
    await authService.createAdminUser({ email: 'reviewer@test.local', displayName: 'Reviewer', password, role: 'reviewer' });
    await authService.createAdminUser({ email: 'viewer@test.local', displayName: 'Viewer', password, role: 'viewer' });
    await authService.createAdminUser({ email: 'partner@test.local', displayName: 'Partner', password, role: 'cinema_partner' });

    const adminTok = (await authService.login({ email: 'admin@test.local', password })).token;
    const revTok = (await authService.login({ email: 'reviewer@test.local', password })).token;
    const viewTok = (await authService.login({ email: 'viewer@test.local', password })).token;
    const partTok = (await authService.login({ email: 'partner@test.local', password })).token;

    const proxy = createProxyServer({
      autoConnectDb: false,
      authService,
      partnerIntegrationService,
      allowedOrigins: ['http://localhost:5173'],
      reviewRateLimitMax: 50,
    });

    // 401 unauthenticated
    const noAuth = await callProxy(proxy, 'GET', '/api/admin/partner-integrations');
    assert(noAuth.statusCode === 401, `Expected 401 unauthenticated, got ${noAuth.statusCode}`, errors);

    // 403 for viewer, reviewer, cinema_partner
    for (const [label, tok] of [
      ['viewer', viewTok],
      ['reviewer', revTok],
      ['cinema_partner', partTok],
    ]) {
      const rList = await callProxy(proxy, 'GET', '/api/admin/partner-integrations', {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const rCreate = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
        headers: { Authorization: `Bearer ${tok}` },
        body: { providerName: 'denied-test', displayName: 'Denied', integrationMode: 'manual_portal' },
      });
      assert(rList.statusCode === 403, `${label} GET must be 403, got ${rList.statusCode}`, errors);
      assert(rCreate.statusCode === 403, `${label} POST must be 403, got ${rCreate.statusCode}`, errors);
    }

    // 403 disallowed Origin
    const badOrigin = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}`, Origin: 'https://evil.example.com' },
      body: { providerName: 'evil-origin', displayName: 'Evil', integrationMode: 'manual_portal' },
    });
    assert(badOrigin.statusCode === 403, `Expected 403 bad Origin, got ${badOrigin.statusCode}`, errors);

    // 415 wrong Content-Type & 413 oversized payload & 400 malformed JSON/encoding
    const wrongCt = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}`, 'Content-Type': 'text/plain' },
      rawBody: 'hello',
    });
    assert(wrongCt.statusCode === 415, `Expected 415 wrong content-type, got ${wrongCt.statusCode}`, errors);

    const badJson = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}`, 'Content-Type': 'application/json' },
      rawBody: '{not json',
    });
    assert(badJson.statusCode === 400, `Expected 400 malformed JSON, got ${badJson.statusCode}`, errors);

    const tooBig = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}`, 'Content-Type': 'application/json' },
      rawBody: JSON.stringify({ pad: 'x'.repeat(40 * 1024) }),
    });
    assert(tooBig.statusCode === 413, `Expected 413 oversized payload, got ${tooBig.statusCode}`, errors);

    const badPct = await callProxy(proxy, 'GET', '/api/admin/partner-integrations/%E0%A4%A', {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert(badPct.statusCode === 400, `Expected 400 malformed percent encoding, got ${badPct.statusCode}`, errors);

    // Admin full CRUD lifecycle over HTTP
    const createRes = await callProxy(proxy, 'POST', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}` },
      body: {
        providerName: 'http-acme',
        displayName: 'HTTP Acme Cinema',
        integrationMode: 'pull_api',
        baseUrl: 'https://api.acme-cinemas.example/v1',
        authScheme: 'api_key_header_env',
        credentialEnvVar: TEST_ENV_VAR,
        authHeaderName: 'X-Acme-Key',
        commercialAgreementVerified: true,
      },
    });
    assert(createRes.statusCode === 201, `Expected 201 create, got ${createRes.statusCode}: ${createRes.body}`, errors);
    assert(!createRes.body.includes(TEST_SECRET), 'HTTP create response must not leak secret', errors);
    const createdId = JSON.parse(createRes.body)?.integration?.id;
    if (createdId) {
      const getRes = await callProxy(proxy, 'GET', `/api/admin/partner-integrations/${createdId}`, {
        headers: { Authorization: `Bearer ${adminTok}` },
      });
      assert(getRes.statusCode === 200 && !getRes.body.includes(TEST_SECRET), 'HTTP GET must succeed without secret', errors);

      const valRes = await callProxy(proxy, 'POST', `/api/admin/partner-integrations/${createdId}/validate`, {
        headers: { Authorization: `Bearer ${adminTok}` },
      });
      const valJson = JSON.parse(valRes.body);
      assert(
        valRes.statusCode === 200 &&
          valJson.ok === false &&
          valJson.code === 'NO_LIVE_CONNECTOR_REGISTERED',
        `HTTP validate must report NO_LIVE_CONNECTOR_REGISTERED, got ${valRes.body}`,
        errors
      );

      const disRes = await callProxy(proxy, 'POST', `/api/admin/partner-integrations/${createdId}/disable`, {
        headers: { Authorization: `Bearer ${adminTok}` },
        body: { reason: 'Maintenance window' },
      });
      assert(
        disRes.statusCode === 200 && JSON.parse(disRes.body).integration.status === 'disabled',
        `HTTP disable must set disabled, got ${disRes.body}`,
        errors
      );
    }

    // Rate limiting check
    const limitedProxy = createProxyServer({
      autoConnectDb: false,
      authService,
      partnerIntegrationService,
      reviewRateLimitMax: 1,
    });
    const rl1 = await callProxy(limitedProxy, 'GET', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    const rl2 = await callProxy(limitedProxy, 'GET', '/api/admin/partner-integrations', {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert(rl1.statusCode === 200 && rl2.statusCode === 429, `Expected 200 then 429, got ${rl1.statusCode}/${rl2.statusCode}`, errors);

    // Frontend secret hygiene check
    const srcDir = path.join(projectRoot, 'src');
    const scanFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) scanFiles.push(full);
      }
    };
    walk(srcDir);
    const leakedInSrc = scanFiles.filter((f) =>
      /CINECOMPARE_PARTNER_/.test(fs.readFileSync(f, 'utf8'))
    );
    assert(
      leakedInSrc.length === 0,
      `Frontend src/ must never reference CINECOMPARE_PARTNER_* env vars: ${leakedInSrc.join(', ')}`,
      errors
    );

    results.push('Proxy HTTP endpoints (501/401/403 RBAC/Origin/415/413/400/429/CRUD) & frontend hygiene');
  }

  console.log('--- CINECOMPARE PHASE 8A PARTNER INTEGRATION CHECK REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error('FAIL  partner-integration-check:', err);
  process.exit(1);
});
