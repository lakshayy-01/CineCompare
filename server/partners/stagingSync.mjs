import { createDbPool, describeDbTarget } from '../db/client.mjs';
import { createAuditLogService } from '../auth/auditLog.mjs';
import { hasPermission } from '../auth/sessionService.mjs';
import { sanitizeErrorMessage } from '../sync/contracts.mjs';
import { createPartnerConnectorRegistry, createPartnerSyncAdapter } from './connectorBase.mjs';
import { resolvePartnerCredentialHandle } from './credentials.mjs';
import { createPartnerIntegrationService } from './integrationService.mjs';
import {
  buildShowtimeSnapshot,
  derivePartnerSlotKey,
  PARTNER_PROVIDER_NAME,
  PARTNER_SOURCE_TYPE,
  validateShowtimeSubmissionPayload,
} from './partnerService.mjs';

export const DRY_RUN_BANNER = 'DRY RUN — NO DATABASE WRITES';
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB total across pages
export const DEFAULT_MAX_RECORD_BYTES = 16 * 1024; // 16 KiB per record
export const DEFAULT_MAX_PAYLOAD_DEPTH = 6;
export const DEFAULT_MAX_STRING_LENGTH = 500;
export const DEFAULT_MAX_RECORDS = 100;
export const MAX_ALLOWED_RECORDS = 500;
export const DEFAULT_MAX_PAGES = 1;
export const MAX_ALLOWED_PAGES = 5;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLOT_KEY_RE = /^[a-z0-9][a-z0-9_-]{2,179}$/i;

export class PartnerStagingError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'PartnerStagingError';
    this.code = code;
    this.status = status;
  }
}

function parseBoundedIntArg(rawValue, fallback, min, max) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return fallback;
  const num = Number(rawValue);
  if (!Number.isSafeInteger(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function getArgValue(argv, prefix) {
  const entry = argv.find((arg) => arg.startsWith(prefix));
  return entry ? entry.slice(prefix.length).trim() : null;
}

/**
 * Parses CLI arguments safely with hard upper/lower bounds on all execution limits.
 */
export function parsePartnerSyncArgs(argv = [], env = process.env) {
  const dryRun = argv.includes('--dry-run');
  const integrationId = getArgValue(argv, '--integration-id=');
  const adminId = getArgValue(argv, '--admin-id=') ?? (env.CINECOMPARE_PARTNER_SYNC_ADMIN_ID?.trim() || null);
  const submittedByUserId = getArgValue(argv, '--submitted-by=') ?? adminId;

  const maxRecords = parseBoundedIntArg(
    getArgValue(argv, '--max-records='),
    DEFAULT_MAX_RECORDS,
    1,
    MAX_ALLOWED_RECORDS
  );
  const maxPages = parseBoundedIntArg(
    getArgValue(argv, '--max-pages='),
    DEFAULT_MAX_PAGES,
    1,
    MAX_ALLOWED_PAGES
  );
  const timeoutMs = parseBoundedIntArg(
    getArgValue(argv, '--timeout-ms='),
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS
  );
  const maxResponseBytes = parseBoundedIntArg(
    getArgValue(argv, '--max-response-bytes='),
    DEFAULT_MAX_RESPONSE_BYTES,
    1024,
    DEFAULT_MAX_RESPONSE_BYTES
  );
  const maxRecordBytes = parseBoundedIntArg(
    getArgValue(argv, '--max-record-bytes='),
    DEFAULT_MAX_RECORD_BYTES,
    256,
    DEFAULT_MAX_RECORD_BYTES
  );

  return {
    dryRun,
    integrationId,
    adminId,
    submittedByUserId,
    maxRecords,
    maxPages,
    timeoutMs,
    maxResponseBytes,
    maxRecordBytes,
    maxPayloadDepth: DEFAULT_MAX_PAYLOAD_DEPTH,
    maxStringLength: DEFAULT_MAX_STRING_LENGTH,
  };
}

/**
 * Enforces structural depth, circular-reference protection, string lengths,
 * and serialized UTF-8 byte cap before a record enters normalization or SQL.
 */
export function validatePayloadBounds(
  value,
  {
    maxBytes = DEFAULT_MAX_RECORD_BYTES,
    maxDepth = DEFAULT_MAX_PAYLOAD_DEPTH,
    maxStringLength = DEFAULT_MAX_STRING_LENGTH,
  } = {}
) {
  const seen = new WeakSet();

  const walk = (node, depth) => {
    if (node === null || node === undefined) return;
    const t = typeof node;
    if (t === 'string') {
      if (node.length > maxStringLength) {
        throw new PartnerStagingError(
          'STRING_TOO_LONG',
          400,
          `Payload string length exceeds maximum (${maxStringLength} chars).`
        );
      }
      return;
    }
    if (t === 'number' || t === 'boolean') return;
    if (t !== 'object') {
      throw new PartnerStagingError(
        'INVALID_PAYLOAD_VALUE',
        400,
        `Unsupported value type "${t}" in partner payload.`
      );
    }
    if (depth > maxDepth) {
      throw new PartnerStagingError(
        'PAYLOAD_DEPTH_EXCEEDED',
        400,
        `Payload nesting depth exceeds maximum (${maxDepth}).`
      );
    }
    if (seen.has(node)) {
      throw new PartnerStagingError(
        'CIRCULAR_PAYLOAD',
        400,
        'Circular references are not allowed in partner payloads.'
      );
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
    } else {
      for (const key of Object.keys(node)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          throw new PartnerStagingError(
            'FORBIDDEN_PAYLOAD_KEY',
            400,
            `Forbidden key "${key}" in partner payload.`
          );
        }
        if (key.length > 100) {
          throw new PartnerStagingError('KEY_TOO_LONG', 400, 'Payload object key exceeds 100 chars.');
        }
        walk(node[key], depth + 1);
      }
    }
  };

  walk(value, 0);

  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new PartnerStagingError('INVALID_PAYLOAD', 400, 'Payload could not be serialized as JSON.');
  }
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > maxBytes) {
    throw new PartnerStagingError(
      'RECORD_TOO_LARGE',
      413,
      `Record payload (${byteLength} bytes) exceeds limit (${maxBytes} bytes).`
    );
  }
  return byteLength;
}

/**
 * Validates and normalizes an incoming partner showtime record strictly for
 * staging into `partner_submissions` (status='pending').
 *
 * Honesty & isolation rules:
 * - Rejects demo records (`dataSource: 'demo'` or `isDemo: true`).
 * - Requires resolved provider-scoped `cinemaRow` and `movieRow` (or checks format in dry-run).
 * - Preserves NULL fees/taxes/final (never applies demo GST) and defaults availability to 'unknown'.
 * - Never fabricates missing showtimes, prices, seats, or URLs.
 */
export function normalizeStagedShowtimeRecord(
  raw,
  {
    cinemaRow,
    movieRow,
    providerName,
    limits = {},
  }
) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PartnerStagingError('INVALID_RECORD', 400, 'Showtime record must be a JSON object.');
  }
  if ((raw.dataSource !== undefined && raw.dataSource !== 'provider') || raw.isDemo === true) {
    throw new PartnerStagingError(
      'DEMO_DATA_REJECTED',
      400,
      'Demo records cannot be staged through partner sync.'
    );
  }

  validatePayloadBounds(raw, {
    maxBytes: limits.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES,
    maxDepth: limits.maxPayloadDepth ?? DEFAULT_MAX_PAYLOAD_DEPTH,
    maxStringLength: limits.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH,
  });

  if (!cinemaRow?.id || !cinemaRow?.city_id || !cinemaRow?.cinema_key) {
    throw new PartnerStagingError('UNRESOLVED_CINEMA', 422, 'Provider cinema could not be resolved.');
  }
  if (!movieRow?.id || !movieRow?.title) {
    throw new PartnerStagingError('UNRESOLVED_MOVIE', 422, 'Provider movie could not be resolved.');
  }

  // Convert displayTime / startsAt without fabricating missing values
  let displayTime = typeof raw.displayTime === 'string' && raw.displayTime.trim() ? raw.displayTime.trim() : null;
  let showDate = typeof raw.showDate === 'string' && raw.showDate.trim() ? raw.showDate.trim() : null;

  if ((!displayTime || !showDate) && typeof raw.startsAt === 'string' && raw.startsAt.trim()) {
    const dt = new Date(raw.startsAt);
    if (!Number.isNaN(dt.getTime())) {
      if (!showDate) {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(dt);
        showDate = `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
      }
      if (!displayTime) {
        displayTime = new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).format(dt);
      }
    }
  }

  const normalized = validateShowtimeSubmissionPayload({
    movieId: movieRow.id,
    showDate,
    displayTime,
    period: raw.period,
    language: raw.language,
    format: raw.format,
    screenLabel: raw.screenLabel ?? null,
    seatTier: raw.seatTier ?? 'Classic',
    availability: raw.availability ?? 'unknown',
    seatsNote: raw.seatsNote ?? '',
    bookingUrl: raw.bookingUrl ?? null,
    scheduleStatus: raw.scheduleStatus ?? 'scheduled',
    pricing: raw.pricing ?? null,
    feeSourceNote: raw.feeSourceNote ?? `Staged from authorized partner (${providerName}).`,
  });

  normalized.movieTitle = movieRow.title;

  let targetSlotKey;
  if (typeof raw.slotKey === 'string' && raw.slotKey.trim()) {
    const candidate = raw.slotKey.trim();
    if (!SLOT_KEY_RE.test(candidate)) {
      throw new PartnerStagingError(
        'INVALID_SLOT_KEY',
        400,
        'slotKey contains invalid characters or length (expected 3-180 alphanumeric/_/-).'
      );
    }
    targetSlotKey = candidate;
  } else {
    targetSlotKey = derivePartnerSlotKey(cinemaRow.cinema_key, normalized);
  }

  return {
    cinemaId: cinemaRow.id,
    cityId: cinemaRow.city_id,
    cinemaKey: cinemaRow.cinema_key,
    targetSlotKey,
    proposedPayload: normalized,
    sourceType: PARTNER_SOURCE_TYPE,
    providerName: PARTNER_PROVIDER_NAME,
    originProviderName: providerName,
  };
}

/**
 * Verifies the trusted execution context directly against PostgreSQL `admin_users`.
 * NEVER trusts caller-supplied role/isActive booleans or bare CLI IDs alone.
 */
async function verifyAuthorizedExecutionContext(pool, { actor, submittedByUserId }) {
  const actorId = typeof actor?.id === 'string' ? actor.id.trim().toLowerCase() : '';
  if (!UUID_RE.test(actorId)) {
    throw new PartnerStagingError(
      'UNAUTHORIZED_ACTOR',
      403,
      'A valid active admin actor UUID is required to run partner sync staging.'
    );
  }

  const actorRes = await pool.query(
    `SELECT id, email, display_name, role, is_active
       FROM admin_users
      WHERE id = $1
      LIMIT 1`,
    [actorId]
  );
  const dbActor = actorRes.rows[0];
  if (!dbActor || dbActor.is_active !== true) {
    throw new PartnerStagingError(
      'UNAUTHORIZED_ACTOR',
      403,
      'Staging execution rejected: admin actor was not found or is inactive.'
    );
  }
  if (dbActor.role !== 'admin' || !hasPermission(dbActor.role, 'partner_integrations:manage')) {
    throw new PartnerStagingError(
      'FORBIDDEN_ACTOR_ROLE',
      403,
      'Staging execution rejected: active admin role with partner_integrations:manage is required.'
    );
  }

  const submitterId =
    typeof submittedByUserId === 'string' && submittedByUserId.trim()
      ? submittedByUserId.trim().toLowerCase()
      : dbActor.id;
  if (!UUID_RE.test(submitterId)) {
    throw new PartnerStagingError(
      'INVALID_SUBMITTER_ID',
      400,
      'submittedByUserId must be a valid UUID.'
    );
  }

  let dbSubmitter = dbActor;
  if (submitterId !== dbActor.id) {
    const subRes = await pool.query(
      `SELECT id, email, display_name, role, is_active
         FROM admin_users
        WHERE id = $1
        LIMIT 1`,
      [submitterId]
    );
    dbSubmitter = subRes.rows[0];
    if (!dbSubmitter || dbSubmitter.is_active !== true) {
      throw new PartnerStagingError(
        'INVALID_SUBMITTER',
        403,
        'Submission attribution user was not found or is inactive.'
      );
    }
    if (dbSubmitter.role !== 'admin' && dbSubmitter.role !== 'cinema_partner') {
      throw new PartnerStagingError(
        'FORBIDDEN_SUBMITTER_ROLE',
        403,
        'submittedByUserId must be an active admin or assigned cinema_partner.'
      );
    }
  }

  return {
    actor: {
      id: dbActor.id,
      email: dbActor.email,
      displayName: dbActor.display_name,
      role: dbActor.role,
    },
    submitter: {
      id: dbSubmitter.id,
      email: dbSubmitter.email,
      displayName: dbSubmitter.display_name,
      role: dbSubmitter.role,
    },
  };
}

function createCombinedTimeoutSignal(timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    const err = new Error(`Partner sync staging timed out after ${timeoutMs}ms.`);
    err.name = 'AbortError';
    controller.abort(err);
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

/**
 * Controlled Partner Sync Staging Pipeline (Phase 8B.2).
 *
 * Guarantees:
 * - Dry-run performs ABSOLUTELY ZERO database writes, audit writes, sync_runs writes,
 *   or recordIntegrationSyncOutcome() calls.
 * - Live staging verifies an active admin execution context directly in PostgreSQL.
 * - Stages accepted records ONLY into `partner_submissions` with status='pending'.
 *   NEVER writes to `showtimes`, `cinemas`, `cinema_partner_profiles`, `movies`,
 *   or `movie_city_availability`.
 * - Wraps each record in a SAVEPOINT inside a single transaction so duplicates (23505)
 *   or per-record DB errors never corrupt the batch or trigger false success.
 * - Records secret-redacted sync outcomes via `integrationService.recordIntegrationSyncOutcome()`.
 */
export async function stagePartnerSync({
  integrationId,
  integrationService,
  connectorRegistry,
  pool = null,
  auditLog = null,
  actor = null,
  submittedByUserId = null,
  env = process.env,
  httpClientOptions = {},
  options = {},
} = {}) {
  const dryRun = Boolean(options.dryRun);
  const maxRecords = parseBoundedIntArg(options.maxRecords, DEFAULT_MAX_RECORDS, 1, MAX_ALLOWED_RECORDS);
  const maxPages = parseBoundedIntArg(options.maxPages, DEFAULT_MAX_PAGES, 1, MAX_ALLOWED_PAGES);
  const timeoutMs = parseBoundedIntArg(options.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const maxResponseBytes = parseBoundedIntArg(
    options.maxResponseBytes,
    DEFAULT_MAX_RESPONSE_BYTES,
    1024,
    DEFAULT_MAX_RESPONSE_BYTES
  );
  const maxRecordBytes = parseBoundedIntArg(
    options.maxRecordBytes,
    DEFAULT_MAX_RECORD_BYTES,
    256,
    DEFAULT_MAX_RECORD_BYTES
  );
  const maxPayloadDepth = parseBoundedIntArg(
    options.maxPayloadDepth,
    DEFAULT_MAX_PAYLOAD_DEPTH,
    1,
    DEFAULT_MAX_PAYLOAD_DEPTH
  );
  const maxStringLength = parseBoundedIntArg(
    options.maxStringLength,
    DEFAULT_MAX_STRING_LENGTH,
    64,
    DEFAULT_MAX_STRING_LENGTH
  );

  if (!integrationService || typeof integrationService.getIntegrationById !== 'function') {
    throw new PartnerStagingError('MISSING_INTEGRATION_SERVICE', 500, 'integrationService is required.');
  }

  // 1. Live staging MUST have a pool, audit logger & verified active admin context before touching any connector.
  let authContext = null;
  if (!dryRun) {
    if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
      throw new PartnerStagingError(
        'MISSING_DATABASE_POOL',
        500,
        'PostgreSQL pool is required for non-dry-run partner sync staging.'
      );
    }
    if (!auditLog || typeof auditLog.recordEvent !== 'function') {
      throw new PartnerStagingError(
        'MISSING_AUDIT_LOG',
        500,
        'Audit log service with recordEvent() is required for live partner sync staging.'
      );
    }
    authContext = await verifyAuthorizedExecutionContext(pool, {
      actor,
      submittedByUserId: submittedByUserId ?? actor?.id ?? null,
    });
  }

  // 2. Load integration config & verify authorization / isolation gates.
  const integration = await integrationService.getIntegrationById({ integrationId });
  if (integration.dataSource !== 'provider' || integration.isDemo === true) {
    throw new PartnerStagingError(
      'INVALID_DATA_SOURCE',
      400,
      'Partner sync staging is strictly restricted to data_source="provider".'
    );
  }
  if (integration.requiresManualReview !== true) {
    throw new PartnerStagingError(
      'MANUAL_REVIEW_REQUIRED',
      400,
      'Partner sync staging requires manual review enforcement.'
    );
  }
  if (!integration.commercialAgreementVerified) {
    throw new PartnerStagingError(
      'COMMERCIAL_AGREEMENT_UNVERIFIED',
      422,
      'Sync blocked: commercial agreement is not verified for this partner integration.'
    );
  }
  if (!integration.isEnabled) {
    throw new PartnerStagingError(
      'INTEGRATION_DISABLED',
      422,
      'Sync blocked: partner integration is disabled.'
    );
  }

  const credHandle = resolvePartnerCredentialHandle(integration, env);
  const redact = (msg) => credHandle.redact(msg);

  const recordOutcomeSafely = async ({ ok, errorCode = null, errorMessage = null }) => {
    if (dryRun || typeof integrationService.recordIntegrationSyncOutcome !== 'function') return;
    await integrationService.recordIntegrationSyncOutcome({
      integrationId: integration.id,
      ok,
      errorCode,
      errorMessage: errorMessage ? redact(errorMessage) : null,
    });
  };

  // 3. Look up registered connector (empty by default — never fabricate live APIs).
  const definition = connectorRegistry?.get?.(integration.providerName) ?? null;
  if (!definition) {
    const msg =
      'No authorized live connector is registered for this provider yet. Zero records fetched or staged.';
    if (!dryRun) {
      await recordOutcomeSafely({
        ok: false,
        errorCode: 'NO_LIVE_CONNECTOR_REGISTERED',
        errorMessage: msg,
      });
    }
    return {
      mode: dryRun ? 'dry-run' : 'staging',
      banner: dryRun ? DRY_RUN_BANNER : null,
      status: 'skipped_no_connector',
      code: 'NO_LIVE_CONNECTOR_REGISTERED',
      message: msg,
      integrationId: integration.id,
      providerName: integration.providerName,
      dataSource: 'provider',
      isDemo: false,
      requiresManualReview: true,
      recordsRead: 0,
      wouldStage: 0,
      recordsStaged: 0,
      duplicatesSkipped: 0,
      invalidCount: 0,
      unresolvedCount: 0,
      dbErrorCount: 0,
      publishedCount: 0,
    };
  }

  // 4. Fetch bounded pages through Phase 8B.1 hardened adapter with overall execution timeout.
  const adapter = createPartnerSyncAdapter({
    definition,
    integration,
    env,
    httpClientOptions: {
      ...httpClientOptions,
      maxResponseBytes,
    },
  });

  const timeoutCtx = createCombinedTimeoutSignal(timeoutMs, options.signal);
  const rawRecords = [];
  let totalResponseBytes = 0;
  let pagesFetched = 0;
  let cursor = options.cursor ?? null;
  let fetchError = null;

  try {
    while (pagesFetched < maxPages && rawRecords.length < maxRecords) {
      pagesFetched += 1;
      const snapshot = await adapter.fetchSnapshot({ cursor, signal: timeoutCtx.signal });
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new PartnerStagingError('INVALID_SNAPSHOT', 502, 'Connector returned invalid snapshot object.');
      }
      if (
        (snapshot.dataSource !== undefined && snapshot.dataSource !== 'provider') ||
        snapshot.isDemo === true
      ) {
        throw new PartnerStagingError(
          'INVALID_DATA_SOURCE',
          400,
          'Connector snapshot attempted to spoof demo dataSource.'
        );
      }

      const pageBytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
      totalResponseBytes += pageBytes;
      if (totalResponseBytes > maxResponseBytes) {
        throw new PartnerStagingError(
          'RESPONSE_TOO_LARGE',
          413,
          `Combined snapshot payload (${totalResponseBytes} bytes) exceeds limit (${maxResponseBytes} bytes).`
        );
      }

      const items = Array.isArray(snapshot.showtimes) ? snapshot.showtimes : [];
      const remaining = maxRecords - rawRecords.length;
      if (items.length > remaining) {
        rawRecords.push(...items.slice(0, remaining));
        break;
      }
      rawRecords.push(...items);

      if (!snapshot.nextCursor) break;
      cursor = snapshot.nextCursor;
    }
  } catch (err) {
    fetchError = err;
  } finally {
    timeoutCtx.cleanup();
  }

  if (fetchError) {
    const code = timeoutCtx.didTimeout()
      ? 'SYNC_TIMEOUT'
      : String(fetchError?.code ?? fetchError?.name ?? 'SYNC_FETCH_ERROR').slice(0, 80);
    const safeMsg = redact(fetchError?.message ?? 'Partner sync fetch failed.');

    if (!dryRun) {
      await pool
        .query(
          `INSERT INTO sync_runs (
             provider_name, data_source, is_demo, sync_scope, status,
             finished_at, records_read, records_upserted, error_count, error_summary
           )
           VALUES ($1, 'provider', FALSE, 'partner_staging', 'failed', NOW(), $2, 0, 1, $3::jsonb)`,
          [
            integration.providerName,
            rawRecords.length,
            JSON.stringify({ code, message: safeMsg, integrationId: integration.id }),
          ]
        )
        .catch(() => {});

      await recordOutcomeSafely({ ok: false, errorCode: code, errorMessage: safeMsg });
    }

    return {
      mode: dryRun ? 'dry-run' : 'staging',
      banner: dryRun ? DRY_RUN_BANNER : null,
      status: 'failed',
      code,
      message: safeMsg,
      integrationId: integration.id,
      providerName: integration.providerName,
      dataSource: 'provider',
      isDemo: false,
      requiresManualReview: true,
      pagesFetched,
      totalResponseBytes,
      recordsRead: rawRecords.length,
      wouldStage: 0,
      recordsStaged: 0,
      duplicatesSkipped: 0,
      invalidCount: 0,
      unresolvedCount: 0,
      dbErrorCount: 0,
      publishedCount: 0,
    };
  }

  // 5. Read-only lookup helper strictly scoped to data_source='provider'
  const lookupCinema = async (reader, cinemaKey) => {
    const res = await reader.query(
      `SELECT id, city_id, cinema_key, data_source
         FROM cinemas
        WHERE cinema_key = $1 AND data_source = 'provider'
        LIMIT 1`,
      [cinemaKey]
    );
    return res.rows[0] ?? null;
  };
  const lookupMovie = async (reader, movieKey) => {
    const res = await reader.query(
      `SELECT id, movie_key, title, data_source
         FROM movies
        WHERE movie_key = $1 AND data_source = 'provider'
        LIMIT 1`,
      [movieKey]
    );
    return res.rows[0] ?? null;
  };

  const invalidRecords = [];
  const unresolvedRecords = [];
  const dbErrors = [];
  const seenBatchKeys = new Set();
  const stagedCandidates = [];
  let duplicatesSkipped = 0;

  // Validate & resolve records (strictly read-only queries)
  const reader = pool && typeof pool.query === 'function' ? pool : null;
  for (let idx = 0; idx < rawRecords.length; idx += 1) {
    const raw = rawRecords[idx];
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new PartnerStagingError('INVALID_RECORD', 400, 'Showtime record must be a JSON object.');
      }
      if ((raw.dataSource !== undefined && raw.dataSource !== 'provider') || raw.isDemo === true) {
        throw new PartnerStagingError(
          'DEMO_DATA_REJECTED',
          400,
          'Demo records cannot be staged through partner sync.'
        );
      }

      validatePayloadBounds(raw, {
        maxBytes: maxRecordBytes,
        maxDepth: maxPayloadDepth,
        maxStringLength,
      });

      const cinemaKey = typeof raw.cinemaKey === 'string' ? raw.cinemaKey.trim() : '';
      const movieKey = typeof raw.movieKey === 'string' ? raw.movieKey.trim() : '';
      if (!cinemaKey || !movieKey) {
        throw new PartnerStagingError(
          'MISSING_ENTITY_KEY',
          400,
          'Incoming record must include non-empty cinemaKey and movieKey.'
        );
      }

      if (!reader) {
        // Pure offline dry-run validation (zero DB access of any kind)
        const syntheticCinema = { id: '00000000-0000-0000-0000-000000000001', city_id: '00000000-0000-0000-0000-000000000002', cinema_key: cinemaKey };
        const syntheticMovie = { id: '00000000-0000-0000-0000-000000000003', title: movieKey };
        const normalized = normalizeStagedShowtimeRecord(raw, {
          cinemaRow: syntheticCinema,
          movieRow: syntheticMovie,
          providerName: integration.providerName,
          limits: { maxRecordBytes, maxPayloadDepth, maxStringLength },
        });
        const dedupKey = `${cinemaKey}:showtime_upsert:${normalized.targetSlotKey}`;
        if (seenBatchKeys.has(dedupKey)) {
          duplicatesSkipped += 1;
          continue;
        }
        seenBatchKeys.add(dedupKey);
        stagedCandidates.push(normalized);
        continue;
      }

      const [cinemaRow, movieRow] = await Promise.all([
        lookupCinema(reader, cinemaKey),
        lookupMovie(reader, movieKey),
      ]);
      if (!cinemaRow || !movieRow) {
        unresolvedRecords.push({
          index: idx,
          code: !cinemaRow ? 'UNRESOLVED_CINEMA' : 'UNRESOLVED_MOVIE',
          message: !cinemaRow
            ? `Provider cinema "${cinemaKey}" not found.`
            : `Provider movie "${movieKey}" not found.`,
        });
        continue;
      }

      if (integration.cinemaId && cinemaRow.id !== integration.cinemaId) {
        invalidRecords.push({
          index: idx,
          code: 'CINEMA_SCOPE_MISMATCH',
          message: `Record cinema "${cinemaKey}" does not match integration-bound cinema.`,
        });
        continue;
      }

      const normalized = normalizeStagedShowtimeRecord(raw, {
        cinemaRow,
        movieRow,
        providerName: integration.providerName,
        limits: { maxRecordBytes, maxPayloadDepth, maxStringLength },
      });

      const dedupKey = `${normalized.cinemaId}:showtime_upsert:${normalized.targetSlotKey}`;
      if (seenBatchKeys.has(dedupKey)) {
        duplicatesSkipped += 1;
        continue;
      }
      seenBatchKeys.add(dedupKey);
      stagedCandidates.push(normalized);
    } catch (err) {
      invalidRecords.push({
        index: idx,
        code: String(err?.code ?? 'INVALID_RECORD').slice(0, 80),
        message: redact(err?.message ?? 'Invalid incoming partner record.'),
      });
    }
  }

  // 6. DRY-RUN EXIT — ABSOLUTELY ZERO WRITES (no sync_runs, no submissions, no audit, no outcome update).
  if (dryRun) {
    const issueCount = invalidRecords.length + unresolvedRecords.length;
    const status =
      stagedCandidates.length === 0 && issueCount > 0
        ? 'failed'
        : issueCount > 0
          ? 'partial'
          : 'succeeded';
    return {
      mode: 'dry-run',
      banner: DRY_RUN_BANNER,
      status,
      integrationId: integration.id,
      providerName: integration.providerName,
      dataSource: 'provider',
      isDemo: false,
      requiresManualReview: true,
      pagesFetched,
      totalResponseBytes,
      recordsRead: rawRecords.length,
      wouldStage: stagedCandidates.length,
      recordsStaged: 0,
      duplicatesSkipped,
      invalidCount: invalidRecords.length,
      unresolvedCount: unresolvedRecords.length,
      dbErrorCount: 0,
      publishedCount: 0,
      sampleInvalid: invalidRecords.slice(0, 5),
      sampleUnresolved: unresolvedRecords.slice(0, 5),
    };
  }

  // 7. LIVE STAGING — Out-of-tx sync_runs row + tx advisory locks + per-record SAVEPOINTs.
  //    NEVER writes to canonical tables. Post-COMMIT outcome failures never mark committed runs failed.
  let recordsStaged = 0;
  let syncRunId = null;
  let committed = false;
  let finalStatus = 'failed';
  let totalIssues = 0;
  let errorSummary = null;

  const initRunRes = await pool.query(
    `INSERT INTO sync_runs (
       provider_name, data_source, is_demo, sync_scope, status
     )
     VALUES ($1, 'provider', FALSE, 'partner_staging', 'running')
     RETURNING id`,
    [integration.providerName]
  );
  syncRunId = initRunRes.rows[0]?.id ?? null;

  // Sort unique normalized slot keys deterministically to prevent deadlocks across concurrent syncs
  const sortedSlotLockKeys = [
    ...new Set(stagedCandidates.map((c) => `cinecompare_partner_slot:${c.targetSlotKey.trim().toLowerCase()}`)),
  ].sort();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${Math.max(1000, Math.min(60_000, timeoutMs))}`);

    // Acquire transaction-scoped advisory locks OUTSIDE savepoints so locks remain held until COMMIT
    for (const lockKey of sortedSlotLockKeys) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
    }

    for (let i = 0; i < stagedCandidates.length; i += 1) {
      if (options.signal?.aborted) {
        const abortErr = new Error('Partner sync staging aborted during batch.');
        abortErr.code = 'SYNC_ABORTED';
        throw abortErr;
      }

      const candidate = stagedCandidates[i];
      const spName = `sp_stage_${i}`;
      let insideAudit = false;
      await client.query(`SAVEPOINT ${spName}`);
      try {
        // If attribution submitter is a cinema_partner, verify active assignment to THIS cinema
        if (authContext.submitter.role === 'cinema_partner') {
          const assignRes = await client.query(
            `SELECT 1
               FROM cinema_partner_assignments
              WHERE user_id = $1 AND cinema_id = $2 AND data_source = 'provider' AND is_active = TRUE
              LIMIT 1`,
            [authContext.submitter.id, candidate.cinemaId]
          );
          if (!assignRes.rows[0]) {
            await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
            await client.query(`RELEASE SAVEPOINT ${spName}`);
            invalidRecords.push({
              index: i,
              code: 'SUBMITTER_NOT_ASSIGNED',
              message: `Submitter is not assigned to cinema "${candidate.cinemaKey}".`,
            });
            continue;
          }
        }

        // Check existing pending submissions ACROSS ALL cinemas for this slot key
        const pendingRes = await client.query(
          `SELECT id, cinema_id
             FROM partner_submissions
            WHERE submission_type = 'showtime_upsert'
              AND lower(COALESCE(target_slot_key, '')) = lower($1)
              AND status = 'pending'
            LIMIT 1`,
          [candidate.targetSlotKey]
        );
        const existingPending = pendingRes.rows[0] ?? null;
        if (existingPending) {
          if (existingPending.cinema_id !== candidate.cinemaId) {
            await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
            await client.query(`RELEASE SAVEPOINT ${spName}`);
            invalidRecords.push({
              index: i,
              code: 'SLOT_OWNERSHIP_CONFLICT',
              message: `Pending submission for slot key "${candidate.targetSlotKey}" already exists for another cinema.`,
            });
            continue;
          }
          await client.query(`RELEASE SAVEPOINT ${spName}`);
          duplicatesSkipped += 1;
          continue;
        }

        // Read canonical showtime ownership (read-only) and format snapshot with shared camelCase helper
        const slotOwnerRes = await client.query(
          `SELECT s.*, m.title AS movie_title
             FROM showtimes s
             JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
            WHERE s.slot_key = $1
              AND s.provider_name = $2
              AND s.data_source = 'provider'
              AND s.source_type = 'partner'
            LIMIT 1`,
          [candidate.targetSlotKey, PARTNER_PROVIDER_NAME]
        );
        const existingSlot = slotOwnerRes.rows[0] ?? null;
        if (existingSlot && existingSlot.cinema_id !== candidate.cinemaId) {
          await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
          await client.query(`RELEASE SAVEPOINT ${spName}`);
          invalidRecords.push({
            index: i,
            code: 'SLOT_OWNERSHIP_CONFLICT',
            message: `Slot key "${candidate.targetSlotKey}" is already owned by a different cinema.`,
          });
          continue;
        }
        const previousSnapshot = buildShowtimeSnapshot(existingSlot);

        const partnerNote = `Staged from authorized integration "${integration.providerName}" (awaiting admin approval).`.slice(
          0,
          500
        );

        const insRes = await client.query(
          `INSERT INTO partner_submissions (
             cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
             target_slot_key, proposed_payload, previous_snapshot, status, partner_note
           )
           VALUES ($1, $2, 'provider', $3, 'showtime_upsert', $4, $5::jsonb, $6::jsonb, 'pending', $7)
           RETURNING id, status, target_slot_key`,
          [
            candidate.cinemaId,
            candidate.cityId,
            authContext.submitter.id,
            candidate.targetSlotKey,
            JSON.stringify(candidate.proposedPayload),
            previousSnapshot ? JSON.stringify(previousSnapshot) : null,
            partnerNote,
          ]
        );
        const inserted = insRes.rows[0];

        insideAudit = true;
        await auditLog.recordEvent({
          actor: authContext.actor,
          action: 'partner_submission.created',
          targetType: 'partner_submission',
          targetId: inserted.id,
          newState: {
            status: 'pending',
            cinemaId: candidate.cinemaId,
            targetSlotKey: candidate.targetSlotKey,
            submittedByUserId: authContext.submitter.id,
            requiresAdminApproval: true,
          },
          metadata: {
            stagedBy: 'partner_sync',
            integrationId: integration.id,
            providerName: integration.providerName,
            syncRunId,
          },
          client,
        });
        insideAudit = false;

        await client.query(`RELEASE SAVEPOINT ${spName}`);
        recordsStaged += 1;
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spName}`).catch(() => {});
        await client.query(`RELEASE SAVEPOINT ${spName}`).catch(() => {});
        if (err?.code === '23505') {
          duplicatesSkipped += 1;
        } else {
          dbErrors.push({
            index: i,
            code: insideAudit
              ? 'AUDIT_LOG_ERROR'
              : String(err?.code ?? 'STAGING_INSERT_ERROR').slice(0, 80),
            message: redact(err?.message ?? 'Failed to stage partner submission.'),
          });
        }
      }
    }

    totalIssues = invalidRecords.length + unresolvedRecords.length + dbErrors.length;
    finalStatus =
      recordsStaged === 0 && totalIssues > 0
        ? 'failed'
        : totalIssues > 0
          ? 'partial'
          : 'succeeded';

    errorSummary =
      totalIssues > 0
        ? {
            invalidCount: invalidRecords.length,
            unresolvedCount: unresolvedRecords.length,
            dbErrorCount: dbErrors.length,
            sampleInvalid: invalidRecords.slice(0, 5),
            sampleUnresolved: unresolvedRecords.slice(0, 5),
            sampleDbErrors: dbErrors.slice(0, 5),
          }
        : null;

    await client.query('COMMIT');
    committed = true;
  } catch (err) {
    if (!committed) {
      await client.query('ROLLBACK').catch(() => {});
      const errCode = String(err?.code ?? 'STAGING_TX_ERROR').slice(0, 80);
      const safeMsg = redact(err?.message ?? 'Partner sync staging transaction failed.');
      if (syncRunId) {
        await pool
          .query(
            `UPDATE sync_runs
                SET status = 'failed',
                    finished_at = NOW(),
                    records_read = $2,
                    records_upserted = 0,
                    error_count = 1,
                    error_summary = $3::jsonb
              WHERE id = $1`,
            [
              syncRunId,
              rawRecords.length,
              JSON.stringify({ code: errCode, message: safeMsg, integrationId: integration.id }),
            ]
          )
          .catch(() => {});
      }
      await recordOutcomeSafely({
        ok: false,
        errorCode: errCode,
        errorMessage: safeMsg,
      }).catch(() => {});
      throw new PartnerStagingError(errCode === 'SYNC_ABORTED' ? 'SYNC_ABORTED' : 'STAGING_TX_ERROR', 500, safeMsg);
    }
    throw err;
  } finally {
    client.release();
  }

  // Post-COMMIT telemetry — failures here MUST NEVER roll back or mark the committed batch as failed
  let syncRunUpdateError = null;
  if (syncRunId) {
    try {
      await pool.query(
        `UPDATE sync_runs
            SET status = $2,
                finished_at = NOW(),
                records_read = $3,
                records_upserted = $4,
                error_count = $5,
                error_summary = $6::jsonb
          WHERE id = $1`,
        [
          syncRunId,
          finalStatus,
          rawRecords.length,
          recordsStaged,
          totalIssues,
          errorSummary ? JSON.stringify(errorSummary) : null,
        ]
      );
    } catch (err) {
      syncRunUpdateError = redact(err?.message ?? 'Failed to finalize sync_runs row after COMMIT.');
    }
  }

  let outcomeUpdateError = null;
  const outcomeOk = finalStatus === 'succeeded';
  try {
    await recordOutcomeSafely({
      ok: outcomeOk,
      errorCode: outcomeOk
        ? null
        : finalStatus === 'partial'
          ? 'PARTIAL_SYNC_FAILURE'
          : 'SYNC_STAGING_FAILED',
      errorMessage: outcomeOk
        ? null
        : `Staging completed with status="${finalStatus}" (${totalIssues} issue(s): ${invalidRecords.length} invalid, ${unresolvedRecords.length} unresolved, ${dbErrors.length} db errors).`,
    });
  } catch (err) {
    outcomeUpdateError = redact(err?.message ?? 'Failed to update integration outcome after COMMIT.');
  }

  return {
    mode: 'staging',
    banner: null,
    committed: true,
    status: finalStatus,
    syncRunId,
    integrationId: integration.id,
    providerName: integration.providerName,
    dataSource: 'provider',
    isDemo: false,
    requiresManualReview: true,
    pagesFetched,
    totalResponseBytes,
    recordsRead: rawRecords.length,
    wouldStage: stagedCandidates.length,
    recordsStaged,
    duplicatesSkipped,
    invalidCount: invalidRecords.length,
    unresolvedCount: unresolvedRecords.length,
    dbErrorCount: dbErrors.length,
    publishedCount: 0, // Staging pipeline NEVER publishes directly
    ...(syncRunUpdateError ? { syncRunUpdateError } : {}),
    ...(outcomeUpdateError ? { outcomeUpdateError } : {}),
    sampleInvalid: invalidRecords.slice(0, 5),
    sampleUnresolved: unresolvedRecords.slice(0, 5),
    sampleDbErrors: dbErrors.slice(0, 5),
  };
}

async function main() {
  const args = parsePartnerSyncArgs(process.argv.slice(2), process.env);
  if (!args.integrationId) {
    console.error('[sync:partner] ERROR: --integration-id=<uuid> is required.');
    process.exit(1);
  }
  if (!args.dryRun && !args.adminId) {
    console.error('[sync:partner] ERROR: --admin-id=<uuid> (active admin verified in DB) is required for live staging.');
    process.exit(1);
  }
  if (args.dryRun) {
    console.log(DRY_RUN_BANNER);
  }

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    console.error('[sync:partner] ERROR: DATABASE_URL is required to load integration configuration.');
    process.exit(1);
  }

  const pool = createDbPool({ connectionString });
  const auditLog = createAuditLogService({ pool });
  const integrationService = createPartnerIntegrationService({ pool, auditLog });
  // Intentionally empty by default — never register fake live partner APIs.
  const connectorRegistry = createPartnerConnectorRegistry();

  try {
    const summary = await stagePartnerSync({
      integrationId: args.integrationId,
      integrationService,
      connectorRegistry,
      pool,
      auditLog,
      actor: args.adminId ? { id: args.adminId } : null,
      submittedByUserId: args.submittedByUserId,
      options: {
        dryRun: args.dryRun,
        maxRecords: args.maxRecords,
        maxPages: args.maxPages,
        timeoutMs: args.timeoutMs,
        maxResponseBytes: args.maxResponseBytes,
        maxRecordBytes: args.maxRecordBytes,
      },
    });
    console.log(
      JSON.stringify({ target: describeDbTarget(connectionString), ...summary }, null, 2)
    );
    if (summary.status === 'failed') {
      process.exit(1);
    }
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[sync:partner] ERROR:', sanitizeErrorMessage(err?.message ?? 'Partner sync staging failed.'));
    process.exit(1);
  });
}
