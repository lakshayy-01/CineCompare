/**
 * Automated tests for CineCompare Phase 8B.2: Partner Sync Staging Pipeline.
 *
 * Verifies:
 * 1. Dry-run performs ZERO database writes, audit writes, sync_runs writes, or outcome updates.
 * 2. Active admin execution context is verified directly in PostgreSQL (rejects missing/inactive/non-admin).
 * 3. Bounded limits: total response bytes, per-record bytes, nesting depth, circular refs,
 *    string lengths, record count, pages, and execution timeout.
 * 4. Savepoint-isolated batch staging handles duplicates (in-batch & 23505) and partial DB failures
 *    without corrupting the batch or reporting false success.
 * 5. Zero direct writes/publishing to canonical tables (showtimes, cinemas, cinema_partner_profiles,
 *    movies, movie_city_availability).
 * 6. Honest failure handling, secret redaction, NO_LIVE_CONNECTOR_REGISTERED, demo rejection,
 *    pricing nullability (zero demo GST), and 'unknown' default availability.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuditLogService } from '../server/auth/auditLog.mjs';
import { createPartnerConnectorRegistry } from '../server/partners/connectorBase.mjs';
import { createPartnerIntegrationService } from '../server/partners/integrationService.mjs';
import { PartnerHttpError } from '../server/partners/outboundHttp.mjs';
import { createPartnerService } from '../server/partners/partnerService.mjs';
import {
  DRY_RUN_BANNER,
  normalizeStagedShowtimeRecord,
  parsePartnerSyncArgs,
  stagePartnerSync,
  validatePayloadBounds,
} from '../server/partners/stagingSync.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const TEST_ENV_VAR = 'CINECOMPARE_PARTNER_STAGE_KEY';
const TEST_SECRET = 'SYNTHETIC_STAGING_SECRET_8B2_DO_NOT_LEAK';
const PUBLIC_IP = '93.184.216.34';
const BASE_URL = 'https://partner-stage.example.com/v1';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function assertThrowsCode(fn, expectedCode, label, errors) {
  try {
    fn();
    errors.push(`${label}: expected code ${expectedCode}, but did not throw`);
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

function cloneState(s) {
  return {
    adminUsers: structuredClone(s.adminUsers),
    assignments: structuredClone(s.assignments),
    providerRegistry: structuredClone(s.providerRegistry),
    partnerIntegrations: structuredClone(s.partnerIntegrations),
    cinemas: structuredClone(s.cinemas),
    movies: structuredClone(s.movies),
    showtimes: structuredClone(s.showtimes),
    partnerSubmissions: structuredClone(s.partnerSubmissions),
    syncRuns: structuredClone(s.syncRuns),
    auditLogs: structuredClone(s.auditLogs),
  };
}

function createStagingMockDb() {
  let state = {
    adminUsers: [],
    assignments: [],
    providerRegistry: [],
    partnerIntegrations: [],
    cinemas: [],
    movies: [],
    showtimes: [],
    partnerSubmissions: [],
    syncRuns: [],
    auditLogs: [],
  };
  let txSnapshot = null;
  const savepoints = new Map();
  const queryLog = [];
  let failInsertOnMatch = null;
  let forceDuplicateOnSlot = null;

  const exec = async (sql, params = []) => {
    const text = String(sql).trim();
    const nowIso = new Date().toISOString();
    queryLog.push({ text, params });

    if (/^BEGIN$/i.test(text)) {
      txSnapshot = cloneState(state);
      savepoints.clear();
      return { rows: [], rowCount: 0 };
    }
    if (/^COMMIT$/i.test(text)) {
      txSnapshot = null;
      savepoints.clear();
      return { rows: [], rowCount: 0 };
    }
    if (/^ROLLBACK$/i.test(text)) {
      if (txSnapshot) {
        state = txSnapshot;
        txSnapshot = null;
      }
      savepoints.clear();
      return { rows: [], rowCount: 0 };
    }
    const spCreate = text.match(/^SAVEPOINT\s+([a-z0-9_]+)$/i);
    if (spCreate) {
      savepoints.set(spCreate[1], cloneState(state));
      return { rows: [], rowCount: 0 };
    }
    const spRollback = text.match(/^ROLLBACK TO SAVEPOINT\s+([a-z0-9_]+)$/i);
    if (spRollback) {
      const snap = savepoints.get(spRollback[1]);
      if (snap) state = cloneState(snap);
      return { rows: [], rowCount: 0 };
    }
    const spRelease = text.match(/^RELEASE SAVEPOINT\s+([a-z0-9_]+)$/i);
    if (spRelease) {
      savepoints.delete(spRelease[1]);
      return { rows: [], rowCount: 0 };
    }
    if (/^SET LOCAL statement_timeout/i.test(text)) {
      return { rows: [], rowCount: 0 };
    }
    if (/^SELECT pg_advisory_xact_lock\(/i.test(text)) {
      return { rows: [{ pg_advisory_xact_lock: '' }], rowCount: 1 };
    }

    // admin_users
    if (/FROM admin_users/i.test(text) && /WHERE id = \$1/i.test(text)) {
      const row = state.adminUsers.find((u) => u.id === params[0]);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // cinema_partner_assignments
    if (/FROM cinema_partner_assignments/i.test(text)) {
      const found = state.assignments.find(
        (a) => a.user_id === params[0] && a.cinema_id === params[1] && a.is_active === true
      );
      return { rows: found ? [{ '?column?': 1 }] : [], rowCount: found ? 1 : 0 };
    }

    // cinemas
    if (/FROM cinemas/i.test(text) && /WHERE cinema_key = \$1/i.test(text)) {
      const row = state.cinemas.find(
        (c) => c.cinema_key === params[0] && c.data_source === 'provider'
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // movies
    if (/FROM movies/i.test(text) && /WHERE movie_key = \$1/i.test(text)) {
      const row = state.movies.find(
        (m) => m.movie_key === params[0] && m.data_source === 'provider'
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // showtimes (read-only previous snapshot & cross-cinema slot ownership check)
    if (/^SELECT[\s\S]*FROM showtimes/i.test(text)) {
      const row = state.showtimes.find(
        (s) =>
          s.slot_key === params[0] &&
          s.provider_name === params[1] &&
          s.data_source === 'provider' &&
          s.source_type === 'partner'
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    // provider_registry
    if (/INSERT INTO provider_registry/i.test(text)) {
      if (!state.providerRegistry.some((p) => p.provider_name === params[0])) {
        state.providerRegistry.push({
          provider_name: params[0],
          data_source: 'provider',
          is_demo: false,
          display_name: params[1],
          is_enabled: false,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // partner_integrations
    if (/INSERT INTO partner_integrations/i.test(text)) {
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

    // sync_runs
    if (/INSERT INTO sync_runs/i.test(text)) {
      const id = crypto.randomUUID();
      const isFailedDirect = /'failed'/.test(text);
      const row = {
        id,
        provider_name: params[0],
        data_source: 'provider',
        is_demo: false,
        sync_scope: 'partner_staging',
        status: isFailedDirect ? 'failed' : 'running',
        records_read: isFailedDirect ? params[1] : 0,
        records_upserted: 0,
        error_count: isFailedDirect ? 1 : 0,
        error_summary: isFailedDirect ? JSON.parse(params[2]) : null,
      };
      state.syncRuns.push(row);
      return { rows: [{ id }], rowCount: 1 };
    }
    if (/UPDATE sync_runs/i.test(text)) {
      const row = state.syncRuns.find((r) => r.id === params[0]);
      if (row) {
        Object.assign(row, {
          status: params[1],
          records_read: params[2],
          records_upserted: params[3],
          error_count: params[4],
          error_summary: params[5] ? JSON.parse(params[5]) : null,
        });
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    // partner_submissions
    if (/SELECT id, cinema_id[\s\S]*FROM partner_submissions/i.test(text)) {
      const targetKey = String(params[0] ?? '').toLowerCase();
      const dup = state.partnerSubmissions.find(
        (s) =>
          s.submission_type === 'showtime_upsert' &&
          (s.target_slot_key ?? '').toLowerCase() === targetKey &&
          s.status === 'pending'
      );
      return { rows: dup ? [{ id: dup.id, cinema_id: dup.cinema_id }] : [], rowCount: dup ? 1 : 0 };
    }
    if (/SELECT \* FROM partner_submissions WHERE id = \$1/i.test(text)) {
      const row = state.partnerSubmissions.find((s) => s.id === params[0]);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (/SELECT cinema_id, source_type[\s\S]*FROM showtimes/i.test(text)) {
      const row = state.showtimes.find(
        (s) => s.slot_key === params[0] && s.provider_name === params[1] && s.data_source === 'provider'
      );
      return { rows: row ? [{ cinema_id: row.cinema_id, source_type: row.source_type }] : [], rowCount: row ? 1 : 0 };
    }
    if (/INSERT INTO showtimes/i.test(text)) {
      const slotKey = params[0];
      const cinemaId = params[2];
      const existing = state.showtimes.find(
        (s) => s.slot_key === slotKey && s.provider_name === params[25] && s.data_source === 'provider'
      );
      if (existing && (existing.cinema_id !== cinemaId || existing.source_type !== 'partner')) {
        return { rows: [], rowCount: 0 };
      }
      if (!existing) {
        state.showtimes.push({ slot_key: slotKey, cinema_id: cinemaId, source_type: 'partner', provider_name: params[25], data_source: 'provider' });
      }
      return { rows: [{ cinema_id: cinemaId }], rowCount: 1 };
    }
    if (/INSERT INTO partner_submissions/i.test(text)) {
      const slotKey = params[3];
      if (forceDuplicateOnSlot && slotKey === forceDuplicateOnSlot) {
        forceDuplicateOnSlot = null;
        const err = new Error('duplicate key value violates unique constraint "idx_partner_submissions_unique_pending"');
        err.code = '23505';
        throw err;
      }
      if (failInsertOnMatch && slotKey.includes(failInsertOnMatch)) {
        const err = new Error(`simulated DB insert error with secret ${TEST_SECRET}`);
        err.code = 'XX000';
        throw err;
      }
      const dup = state.partnerSubmissions.find(
        (s) =>
          s.cinema_id === params[0] &&
          s.submission_type === 'showtime_upsert' &&
          (s.target_slot_key ?? '') === slotKey &&
          s.status === 'pending'
      );
      if (dup) {
        const err = new Error('duplicate pending submission');
        err.code = '23505';
        throw err;
      }
      const row = {
        id: crypto.randomUUID(),
        cinema_id: params[0],
        city_id: params[1],
        data_source: 'provider',
        submitted_by_user_id: params[2],
        submission_type: 'showtime_upsert',
        target_slot_key: slotKey,
        proposed_payload: JSON.parse(params[4]),
        previous_snapshot: params[5] ? JSON.parse(params[5]) : null,
        status: 'pending',
        partner_note: params[6],
        reviewed_by_user_id: null,
        reviewed_at: null,
        published_at: null,
      };
      state.partnerSubmissions.push(row);
      return { rows: [{ id: row.id, status: row.status, target_slot_key: row.target_slot_key }], rowCount: 1 };
    }

    // admin_audit_logs
    if (/INSERT INTO admin_audit_logs/i.test(text)) {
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
        metadata: params[9] ? JSON.parse(params[9]) : {},
      };
      state.auditLogs.push(row);
      return { rows: [row], rowCount: 1 };
    }

    throw new Error(`Unhandled mock SQL: ${text.slice(0, 140)}`);
  };

  return {
    get state() {
      return state;
    },
    queryLog,
    setFailInsertOnMatch(substr) {
      failInsertOnMatch = substr;
    },
    setForceDuplicateOnSlot(slotKey) {
      forceDuplicateOnSlot = slotKey;
    },
    pool: {
      query: exec,
      async connect() {
        return { query: exec, release() {} };
      },
      async end() {},
    },
  };
}

function makeShowtime(overrides = {}) {
  return {
    cinemaKey: 'prov-cin-ggm-1',
    movieKey: 'prov-mov-1',
    showDate: '2026-12-31',
    displayTime: '07:30 PM',
    language: 'Hindi',
    format: '3D',
    seatTier: 'Prime',
    pricing: { basePricePaise: 32000 },
    ...overrides,
  };
}

async function setupEnv() {
  const db = createStagingMockDb();
  const adminId = crypto.randomUUID();
  const inactiveAdminId = crypto.randomUUID();
  const reviewerId = crypto.randomUUID();
  const partnerId = crypto.randomUUID();
  const cityId = crypto.randomUUID();
  const cinemaId = crypto.randomUUID();
  const demoCinemaId = crypto.randomUUID();
  const movieId = crypto.randomUUID();
  const demoMovieId = crypto.randomUUID();

  db.state.adminUsers.push(
    { id: adminId, email: 'admin@cinecompare.test', display_name: 'Admin', role: 'admin', is_active: true },
    { id: inactiveAdminId, email: 'inactive@cinecompare.test', display_name: 'Inactive', role: 'admin', is_active: false },
    { id: reviewerId, email: 'rev@cinecompare.test', display_name: 'Reviewer', role: 'reviewer', is_active: true },
    { id: partnerId, email: 'partner@cinecompare.test', display_name: 'Partner', role: 'cinema_partner', is_active: true }
  );
  db.state.cinemas.push(
    { id: cinemaId, city_id: cityId, cinema_key: 'prov-cin-ggm-1', data_source: 'provider' },
    { id: demoCinemaId, city_id: cityId, cinema_key: 'demo-cin-1', data_source: 'demo' }
  );
  db.state.movies.push(
    { id: movieId, movie_key: 'prov-mov-1', title: 'Authorized Film', data_source: 'provider' },
    { id: demoMovieId, movie_key: 'demo-mov-1', title: 'Demo Film', data_source: 'demo' }
  );

  const auditLog = createAuditLogService({ pool: db.pool });
  const integrationService = createPartnerIntegrationService({
    pool: db.pool,
    auditLog,
    env: { [TEST_ENV_VAR]: TEST_SECRET },
  });
  const integration = await integrationService.createIntegration({
    payload: {
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      integrationMode: 'pull_api',
      baseUrl: BASE_URL,
      authScheme: 'bearer_env',
      credentialEnvVar: TEST_ENV_VAR,
      commercialAgreementVerified: true,
      isEnabled: true,
    },
    actor: { id: adminId, email: 'admin@cinecompare.test', role: 'admin' },
  });

  // Clear setup query logs/audit so tests inspect only staging behavior
  db.queryLog.length = 0;
  db.state.auditLogs.length = 0;

  return { db, auditLog, integrationService, integration, adminId, inactiveAdminId, reviewerId, partnerId, cinemaId, movieId };
}

async function runTests() {
  const results = [];
  const errors = [];

  // 1. CLI arg bounds & payload bounds guards
  {
    const parsed = parsePartnerSyncArgs([
      '--dry-run',
      '--integration-id=abc',
      '--max-records=9999',
      '--max-pages=99',
      '--timeout-ms=999999',
      '--max-response-bytes=99999999',
      '--max-record-bytes=99999999',
    ]);
    assert(parsed.dryRun === true, 'dryRun flag parsed', errors);
    assert(parsed.maxRecords === 500, `maxRecords clamped to 500, got ${parsed.maxRecords}`, errors);
    assert(parsed.maxPages === 5, `maxPages clamped to 5, got ${parsed.maxPages}`, errors);
    assert(parsed.timeoutMs === 60_000, `timeoutMs clamped to 60000, got ${parsed.timeoutMs}`, errors);
    assert(parsed.maxResponseBytes === 2 * 1024 * 1024, 'maxResponseBytes clamped to 2 MiB', errors);
    assert(parsed.maxRecordBytes === 16 * 1024, 'maxRecordBytes clamped to 16 KiB', errors);

    // Depth, circular ref, prototype pollution, string length, byte cap
    let deep = { leaf: true };
    for (let i = 0; i < 8; i += 1) deep = { child: deep };
    assertThrowsCode(() => validatePayloadBounds(deep, { maxDepth: 6 }), 'PAYLOAD_DEPTH_EXCEEDED', 'Deep payload blocked', errors);

    const circ = {};
    circ.self = circ;
    assertThrowsCode(() => validatePayloadBounds(circ), 'CIRCULAR_PAYLOAD', 'Circular payload blocked', errors);

    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}');
    assertThrowsCode(() => validatePayloadBounds(protoObj), 'FORBIDDEN_PAYLOAD_KEY', '__proto__ blocked', errors);

    assertThrowsCode(
      () => validatePayloadBounds({ note: 'x'.repeat(501) }, { maxStringLength: 500 }),
      'STRING_TOO_LONG',
      'String length cap enforced',
      errors
    );
    assertThrowsCode(
      () => validatePayloadBounds({ a: 'x'.repeat(400) }, { maxBytes: 256 }),
      'RECORD_TOO_LARGE',
      'Record byte cap enforced',
      errors
    );

    results.push('CLI limit clamping & payload depth/circular/key/string/byte guards');
  }

  // 2. Dry-run performs ABSOLUTELY ZERO writes, audit logs, sync_runs, or outcome updates
  {
    const { db, auditLog, integrationService, integration } = await setupEnv();
    const registry = createPartnerConnectorRegistry();
    registry.register({
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: { hasShowtimes: true },
      probe: async () => ({ ok: true }),
      fetchSnapshot: async ({ httpClient }) => {
        const res = await httpClient.request({ method: 'GET', path: '/showtimes' });
        return { showtimes: res.json.showtimes };
      },
    });

    const drySummary = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: {
        dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }],
        transportFn: async () => ({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({
              showtimes: [makeShowtime(), makeShowtime()], // 1 valid + 1 duplicate
            }),
            'utf8'
          ),
        }),
      },
      options: { dryRun: true },
    });

    assert(drySummary.banner === DRY_RUN_BANNER, 'Dry-run banner must match required text', errors);
    assert(drySummary.mode === 'dry-run' && drySummary.wouldStage === 1 && drySummary.recordsStaged === 0, 'Dry-run counts wrong', errors);
    assert(drySummary.duplicatesSkipped === 1 && drySummary.publishedCount === 0, 'Dry-run duplicate count wrong', errors);
    assert(
      !db.queryLog.some((q) => /\b(INSERT|UPDATE|DELETE|BEGIN|COMMIT|SAVEPOINT)\b/i.test(q.text)),
      `Dry-run performed forbidden write SQL: ${JSON.stringify(db.queryLog.map((q) => q.text))}`,
      errors
    );
    assert(
      db.state.partnerSubmissions.length === 0 &&
        db.state.syncRuns.length === 0 &&
        db.state.auditLogs.length === 0 &&
        db.state.partnerIntegrations[0].last_sync_at === null,
      'Dry-run must not write submissions, sync_runs, audit logs, or last_sync_at',
      errors
    );

    results.push('Dry-run zero writes (DB, audit, sync_runs, outcome) & banner verified');
  }

  // 3. Trusted active admin context enforced directly in DB
  {
    const { db, auditLog, integrationService, integration, inactiveAdminId, reviewerId, partnerId } = await setupEnv();
    const emptyRegistry = createPartnerConnectorRegistry();

    await assertRejectsCode(
      () =>
        stagePartnerSync({
          integrationId: integration.id,
          integrationService,
          connectorRegistry: emptyRegistry,
          pool: db.pool,
          auditLog,
          actor: null,
        }),
      'UNAUTHORIZED_ACTOR',
      'Missing actor rejected',
      errors
    );
    await assertRejectsCode(
      () =>
        stagePartnerSync({
          integrationId: integration.id,
          integrationService,
          connectorRegistry: emptyRegistry,
          pool: db.pool,
          auditLog,
          actor: { id: inactiveAdminId, role: 'admin', isActive: true }, // spoofed isActive ignored!
        }),
      'UNAUTHORIZED_ACTOR',
      'Inactive admin rejected despite spoofed caller fields',
      errors
    );
    await assertRejectsCode(
      () =>
        stagePartnerSync({
          integrationId: integration.id,
          integrationService,
          connectorRegistry: emptyRegistry,
          pool: db.pool,
          auditLog,
          actor: { id: reviewerId, role: 'admin' }, // spoofed role ignored!
        }),
      'FORBIDDEN_ACTOR_ROLE',
      'Reviewer rejected despite spoofed role',
      errors
    );
    await assertRejectsCode(
      () =>
        stagePartnerSync({
          integrationId: integration.id,
          integrationService,
          connectorRegistry: emptyRegistry,
          pool: db.pool,
          auditLog,
          actor: { id: partnerId, role: 'admin' },
        }),
      'FORBIDDEN_ACTOR_ROLE',
      'Partner rejected as staging actor',
      errors
    );

    results.push('DB-verified active admin execution context rejects spoofed/inactive/non-admin');
  }

  // 4. Empty default registry reports NO_LIVE_CONNECTOR_REGISTERED honestly
  {
    const { db, auditLog, integrationService, integration, adminId } = await setupEnv();
    const emptyRegistry = createPartnerConnectorRegistry();
    const res = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: emptyRegistry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
    });
    assert(
      res.status === 'skipped_no_connector' &&
        res.code === 'NO_LIVE_CONNECTOR_REGISTERED' &&
        res.recordsStaged === 0 &&
        res.publishedCount === 0,
      `Expected honest NO_LIVE_CONNECTOR_REGISTERED, got ${JSON.stringify(res)}`,
      errors
    );
    assert(
      db.state.partnerIntegrations[0].last_error_code === 'NO_LIVE_CONNECTOR_REGISTERED',
      'Integration outcome must record NO_LIVE_CONNECTOR_REGISTERED',
      errors
    );
    results.push('Empty registry returns NO_LIVE_CONNECTOR_REGISTERED without fabricating data');
  }

  // 5. Savepoint batch staging: valid + demo rejected + oversized + invalid URL + unresolved + duplicate (in-batch & 23505) + partial DB failure + zero canonical writes
  {
    const { db, auditLog, integrationService, integration, adminId } = await setupEnv();
    const registry = createPartnerConnectorRegistry();
    registry.register({
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: { hasShowtimes: true },
      probe: async () => ({ ok: true }),
      fetchSnapshot: async () => ({
        showtimes: [
          makeShowtime({ slotKey: 'stg-ok-1', format: '3D', bookingUrl: 'https://partner.example.com/book/1' }), // valid base_only + 3D + unknown
          makeShowtime({ slotKey: 'stg-ok-1' }), // in-batch duplicate
          makeShowtime({ slotKey: 'stg-dup-db' }), // simulated 23505 race duplicate
          makeShowtime({ slotKey: 'stg-db-fail' }), // simulated per-record DB failure rolled back via savepoint
          makeShowtime({ slotKey: 'stg-demo', isDemo: true }), // demo spoof rejected
          makeShowtime({ slotKey: 'stg-demo-ref', cinemaKey: 'demo-cin-1' }), // demo cinema unresolved in provider scope
          makeShowtime({ slotKey: 'stg-bad-url', bookingUrl: 'http://insecure.example.com/book' }), // non-HTTPS rejected
          makeShowtime({ slotKey: 'stg-oversized', seatsNote: 'x'.repeat(600) }), // string length cap rejected
          makeShowtime({ slotKey: 'stg-ok-2', format: '3D IMAX', pricing: null, availability: 'sold_out' }), // valid pricing=none + sold_out
        ],
      }),
    });

    db.setForceDuplicateOnSlot('stg-dup-db');
    db.setFailInsertOnMatch('stg-db-fail');

    const summary = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
      options: { maxRecords: 20, maxPages: 1 },
    });

    assert(summary.status === 'partial', `Expected partial status, got ${summary.status}`, errors);
    assert(summary.recordsStaged === 2, `Expected 2 staged records, got ${summary.recordsStaged}`, errors);
    assert(summary.duplicatesSkipped === 2, `Expected 2 duplicates skipped, got ${summary.duplicatesSkipped}`, errors);
    assert(summary.invalidCount === 3, `Expected 3 invalid, got ${summary.invalidCount}`, errors);
    assert(summary.unresolvedCount === 1, `Expected 1 unresolved, got ${summary.unresolvedCount}`, errors);
    assert(summary.dbErrorCount === 1, `Expected 1 dbError, got ${summary.dbErrorCount}`, errors);
    assert(summary.publishedCount === 0, 'Staging must NEVER publish directly', errors);

    // Every staged record must be pending, unreviewed, unpublished, base_only/none (NO demo GST!), and 'unknown'/'sold_out'
    for (const sub of db.state.partnerSubmissions) {
      assert(
        sub.status === 'pending' &&
          sub.reviewed_by_user_id === null &&
          sub.reviewed_at === null &&
          sub.published_at === null,
        `Staged submission leaked past pending review: ${JSON.stringify(sub)}`,
        errors
      );
    }
    const ok1 = db.state.partnerSubmissions.find((s) => s.target_slot_key === 'stg-ok-1');
    const ok2 = db.state.partnerSubmissions.find((s) => s.target_slot_key === 'stg-ok-2');
    assert(
      ok1?.proposed_payload.pricing.pricingCompleteness === 'base_only' &&
        ok1.proposed_payload.pricing.convenienceFeePaise === null &&
        ok1.proposed_payload.pricing.taxPaise === null &&
        ok1.proposed_payload.pricing.finalPayablePaise === null &&
        ok1.proposed_payload.availability === 'unknown' &&
        ok1.proposed_payload.format === '3D',
      'Staged record #1 lost honest base_only/unknown/3D semantics',
      errors
    );
    assert(
      ok2?.proposed_payload.pricing.pricingCompleteness === 'none' &&
        ok2.proposed_payload.availability === 'sold_out' &&
        ok2.proposed_payload.format === '3D IMAX',
      'Staged record #2 lost honest none/sold_out/3D IMAX semantics',
      errors
    );

    // Zero writes to canonical tables
    const forbiddenCanonicalWrite = db.queryLog.find((q) =>
      /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(showtimes|cinemas|cinema_partner_profiles|movies|movie_city_availability)\b/i.test(
        q.text
      )
    );
    assert(!forbiddenCanonicalWrite, `Forbidden canonical write SQL executed: ${forbiddenCanonicalWrite?.text}`, errors);

    // Savepoints used, secret redacted, partial failure tracked honestly via recordIntegrationSyncOutcome()
    assert(db.queryLog.some((q) => /^SAVEPOINT /i.test(q.text)), 'SAVEPOINTs must be used for batch isolation', errors);
    assert(
      !JSON.stringify(summary).includes(TEST_SECRET) &&
        !JSON.stringify(db.state.syncRuns).includes(TEST_SECRET) &&
        !JSON.stringify(db.state.auditLogs).includes(TEST_SECRET) &&
        !JSON.stringify(db.state.partnerIntegrations).includes(TEST_SECRET),
      'Secret leaked in summary, sync_runs, audit logs, or integration record',
      errors
    );
    assert(
      db.state.partnerIntegrations[0].status === 'degraded' &&
        db.state.partnerIntegrations[0].last_error_code === 'PARTIAL_SYNC_FAILURE',
      'Partial failure must honestly degrade integration status',
      errors
    );

    results.push('Savepoint batch staging, duplicates, partial failure, pricing honesty & zero canonical writes');
  }

  // 6. All-invalid batch reports 'failed' (never false success); fetch 401 & oversized snapshot recorded cleanly
  {
    const { db, auditLog, integrationService, integration, adminId } = await setupEnv();
    let mode = 'all_invalid';
    const registry = createPartnerConnectorRegistry();
    registry.register({
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: { hasShowtimes: true },
      probe: async () => ({ ok: true }),
      fetchSnapshot: async () => {
        if (mode === 'all_invalid') return { showtimes: [{ cinemaKey: '', movieKey: '' }] };
        if (mode === 'oversized') return { showtimes: [makeShowtime({ seatsNote: 'x'.repeat(2000) })] };
        throw new PartnerHttpError('PARTNER_AUTH_FAILED', `401 unauthorized ${TEST_SECRET}`, {
          status: 401,
          retryable: false,
        });
      },
    });

    const badBatch = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
    });
    assert(
      badBatch.status === 'failed' && badBatch.recordsStaged === 0 && badBatch.invalidCount === 1,
      `All-invalid batch must report status=failed, got ${JSON.stringify(badBatch)}`,
      errors
    );

    mode = 'oversized';
    const bigRes = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
      options: { maxResponseBytes: 1024 },
    });
    assert(
      bigRes.status === 'failed' && bigRes.code === 'RESPONSE_TOO_LARGE',
      `Oversized snapshot must fail with RESPONSE_TOO_LARGE, got ${JSON.stringify(bigRes)}`,
      errors
    );

    mode = 'auth_401';
    const authFail = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
    });
    assert(
      authFail.status === 'failed' &&
        authFail.code === 'PARTNER_AUTH_FAILED' &&
        !String(authFail.message).includes(TEST_SECRET) &&
        db.state.partnerIntegrations[0].status === 'error' &&
        db.state.partnerIntegrations[0].consecutive_failures === 3,
      `3 failures should escalate integration to error with secret redacted: ${JSON.stringify(authFail)}`,
      errors
    );

    results.push('All-invalid batch fails honestly, oversized response blocked & failure escalation verified');
  }

  // 7. Bounded pagination & execution timeout enforcement + zero unauthorized HTTP endpoint added
  {
    const { db, auditLog, integrationService, integration, adminId } = await setupEnv();
    let pages = 0;
    const registry = createPartnerConnectorRegistry();
    registry.register({
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: { hasShowtimes: true },
      probe: async () => ({ ok: true }),
      fetchSnapshot: async ({ cursor, signal }) => {
        pages += 1;
        if (cursor === 'hang') {
          await new Promise((_, reject) => {
            const onAbort = () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            };
            if (signal?.aborted) onAbort();
            else signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        return {
          showtimes: [makeShowtime({ slotKey: `pg-${pages}` })],
          nextCursor: `page-${pages + 1}`,
        };
      },
    });

    const paged = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
      options: { maxPages: 2, maxRecords: 10 },
    });
    assert(
      paged.pagesFetched === 2 && paged.recordsStaged === 2 && pages === 2,
      `Expected maxPages=2 cap, got pagesFetched=${paged.pagesFetched}, staged=${paged.recordsStaged}`,
      errors
    );

    const timedOut = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: registry,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
      options: { cursor: 'hang', timeoutMs: 1000, dryRun: true },
    });
    assert(
      timedOut.status === 'failed' && timedOut.code === 'SYNC_TIMEOUT',
      `Expected SYNC_TIMEOUT, got ${JSON.stringify(timedOut)}`,
      errors
    );

    // Ensure normalizeStagedShowtimeRecord rejects demo data directly
    assertThrowsCode(
      () =>
        normalizeStagedShowtimeRecord(makeShowtime({ dataSource: 'demo' }), {
          cinemaRow: { id: crypto.randomUUID(), city_id: crypto.randomUUID(), cinema_key: 'c1' },
          movieRow: { id: crypto.randomUUID(), title: 'M1' },
          providerName: 'synthetic-stage-partner',
        }),
      'DEMO_DATA_REJECTED',
      'Direct normalize rejects demo dataSource',
      errors
    );

    // Ensure no staging endpoint was added to cinemaProxySkeleton.mjs or src/
    const proxySrc = fs.readFileSync(path.join(projectRoot, 'server/cinemaProxySkeleton.mjs'), 'utf8');
    assert(!proxySrc.includes('stagingSync'), 'No unrequested HTTP staging endpoint in proxy skeleton', errors);

    // Cross-cinema slotKey ownership conflict blocked inside savepoint + advisory lock ordering
    db.state.showtimes.push({
      slot_key: 'owned-by-other-cinema',
      cinema_id: crypto.randomUUID(),
      provider_name: 'cinema-partner',
      data_source: 'provider',
      source_type: 'partner',
    });
    const otherPendingCinemaId = crypto.randomUUID();
    db.state.partnerSubmissions.push({
      id: crypto.randomUUID(),
      cinema_id: otherPendingCinemaId,
      city_id: crypto.randomUUID(),
      data_source: 'provider',
      submitted_by_user_id: adminId,
      submission_type: 'showtime_upsert',
      target_slot_key: 'pending-other-cinema-slot',
      proposed_payload: {},
      previous_snapshot: null,
      status: 'pending',
    });
    const clashRes = await stagePartnerSync({
      integrationId: integration.id,
      integrationService,
      connectorRegistry: (() => {
        const reg = createPartnerConnectorRegistry();
        reg.register({
          providerName: 'synthetic-stage-partner',
          displayName: 'Synthetic Stage Partner',
          dataSource: 'provider',
          integrationMode: 'pull_api',
          requiresManualReview: true,
          capabilities: { hasShowtimes: true },
          probe: async () => ({ ok: true }),
          fetchSnapshot: async () => ({
            showtimes: [
              makeShowtime({ slotKey: 'owned-by-other-cinema' }),
              makeShowtime({ slotKey: 'pending-other-cinema-slot' }),
            ],
          }),
        });
        return reg;
      })(),
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
    });
    assert(
      clashRes.status === 'failed' &&
        clashRes.recordsStaged === 0 &&
        clashRes.invalidCount === 2 &&
        clashRes.sampleInvalid.every((e) => e.code === 'SLOT_OWNERSHIP_CONFLICT'),
      `Cross-cinema canonical & pending slotKey conflicts must be blocked: ${JSON.stringify(clashRes)}`,
      errors
    );
    const lockIdx = db.queryLog.findIndex((q) => /pg_advisory_xact_lock/i.test(q.text));
    const spIdx = db.queryLog.findIndex((q) => /^SAVEPOINT /i.test(q.text));
    assert(
      lockIdx !== -1 && (spIdx === -1 || lockIdx < spIdx),
      'pg_advisory_xact_lock must be acquired OUTSIDE savepoints',
      errors
    );

    // Approval-time reviewSubmission() blocks cross-cinema slot overwrite with 409 SLOT_OWNERSHIP_CONFLICT
    const partnerSvc = createPartnerService({ pool: db.pool, auditLog });
    const otherCinemaId = crypto.randomUUID();
    const attackerSubId = crypto.randomUUID();
    const reviewer2Id = crypto.randomUUID();
    db.state.partnerSubmissions.push({
      id: attackerSubId,
      cinema_id: otherCinemaId,
      city_id: crypto.randomUUID(),
      data_source: 'provider',
      submitted_by_user_id: adminId,
      submission_type: 'showtime_upsert',
      target_slot_key: 'owned-by-other-cinema',
      proposed_payload: {
        movieId: crypto.randomUUID(),
        showDate: '2026-12-31',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        availability: 'unknown',
        pricing: { basePricePaise: 20000 },
      },
      previous_snapshot: null,
      status: 'pending',
    });
    await assertRejectsCode(
      () =>
        partnerSvc.reviewSubmission({
          submissionId: attackerSubId,
          decision: 'approve',
          actor: { id: reviewer2Id, email: 'r2@cinecompare.test', displayName: 'R2', role: 'reviewer' },
        }),
      'SLOT_OWNERSHIP_CONFLICT',
      'Approval-time cross-cinema slot overwrite blocked',
      errors
    );

    // Live staging requires auditLog service
    await assertRejectsCode(
      () =>
        stagePartnerSync({
          integrationId: integration.id,
          integrationService,
          connectorRegistry: createPartnerConnectorRegistry(),
          pool: db.pool,
          auditLog: null,
          actor: { id: adminId },
        }),
      'MISSING_AUDIT_LOG',
      'Live staging without auditLog must fail fast',
      errors
    );

    // Post-COMMIT recordIntegrationSyncOutcome() failure MUST NOT report committed batch as failed
    const failingOutcomeService = {
      ...integrationService,
      recordIntegrationSyncOutcome: async () => {
        throw new Error(`transient outcome write failure ${TEST_SECRET}`);
      },
    };
    const postCommitReg = createPartnerConnectorRegistry();
    postCommitReg.register({
      providerName: 'synthetic-stage-partner',
      displayName: 'Synthetic Stage Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: { hasShowtimes: true },
      probe: async () => ({ ok: true }),
      fetchSnapshot: async () => ({
        showtimes: [makeShowtime({ slotKey: 'post-commit-ok-1' })],
      }),
    });
    const postCommitRes = await stagePartnerSync({
      integrationId: integration.id,
      integrationService: failingOutcomeService,
      connectorRegistry: postCommitReg,
      pool: db.pool,
      auditLog,
      actor: { id: adminId },
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions: { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] },
    });
    assert(
      postCommitRes.committed === true &&
        postCommitRes.status === 'succeeded' &&
        postCommitRes.recordsStaged === 1 &&
        Boolean(postCommitRes.outcomeUpdateError) &&
        !String(postCommitRes.outcomeUpdateError).includes(TEST_SECRET),
      `Post-COMMIT outcome failure must preserve committed success & redact secret: ${JSON.stringify(postCommitRes)}`,
      errors
    );
    const syncedRun = db.state.syncRuns.find((r) => r.id === postCommitRes.syncRunId);
    assert(syncedRun?.status === 'succeeded', 'Committed sync_runs row must stay succeeded', errors);

    results.push('Bounded pagination, execution timeout, slot ownership/race locks, post-COMMIT consistency, audit gate & no public endpoint');
  }

  console.log('--- CINECOMPARE PHASE 8B.2 PARTNER SYNC STAGING CHECK REPORT ---');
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
  console.error('FAIL  partner-sync-staging-check:', err);
  process.exit(1);
});
