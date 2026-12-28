/**
 * Automated tests for Phase 6D.2 Server-Side Provider Sync Framework.
 *
 * NOTE: Synthetic connectors below exist STRICTLY inside this test script and
 * are NEVER wired into server/ or exposed as live provider data.
 */
import {
  isRetryableError,
  sanitizeBookingUrl,
  sanitizeErrorMessage,
  validateConnector,
} from '../server/sync/contracts.mjs';
import {
  normalizeFormat,
  normalizePricing,
  normalizeShowtimeRecord,
} from '../server/sync/normalizer.mjs';
import { computeBackoffMs, createRateLimiter } from '../server/sync/rateLimiter.mjs';
import { runProviderSync } from '../server/sync/runner.mjs';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

/**
 * In-memory sync store strictly for unit-testing runner.mjs without PostgreSQL.
 */
function createInMemorySyncStore() {
  const registry = new Map();
  const locks = new Set();
  const syncRuns = [];
  const showtimes = new Map(); // `${dataSource}|${providerName}|${slotKey}` -> row
  let runSeq = 0;

  return {
    registry,
    syncRuns,
    showtimes,
    async getProviderState(providerName) {
      return registry.get(providerName) ?? null;
    },
    async upsertProviderRegistry(connector) {
      const existing = registry.get(connector.providerName);
      if (existing) {
        registry.set(connector.providerName, {
          ...existing,
          display_name: connector.displayName,
          capabilities: connector.capabilities,
        });
      } else {
        registry.set(connector.providerName, {
          provider_name: connector.providerName,
          data_source: connector.dataSource,
          is_demo: connector.dataSource === 'demo',
          display_name: connector.displayName,
          capabilities: connector.capabilities,
          ttl_minutes: connector.ttlMinutes ?? 60,
          is_enabled: connector.isEnabled ?? true,
          last_attempt_at: null,
          last_success_at: null,
          consecutive_failures: 0,
          backoff_until: null,
        });
      }
    },
    async acquireLock(providerName, dataSource) {
      const key = `${dataSource}:${providerName}`;
      if (locks.has(key)) return null;
      locks.add(key);
      return {
        release: async () => {
          locks.delete(key);
        },
      };
    },
    async startSyncRun({ providerName, dataSource, syncScope, lockOwner, cursorState }) {
      const id = `run-${++runSeq}`;
      const reg = registry.get(providerName);
      if (reg) reg.last_attempt_at = new Date().toISOString();
      syncRuns.push({
        id,
        provider_name: providerName,
        data_source: dataSource,
        sync_scope: syncScope,
        status: 'running',
        lock_owner: lockOwner,
        cursor_state: cursorState,
        records_read: 0,
        records_upserted: 0,
        records_deactivated: 0,
        error_count: 0,
        error_summary: null,
      });
      return id;
    },
    async applySnapshot({ providerName, dataSource, showtimes: rows, isFullSnapshot, todayIst }) {
      const seen = new Set();
      let upserted = 0;
      let deactivated = 0;
      let expired = 0;

      for (const row of rows) {
        const key = `${dataSource}|${providerName}|${row.slotKey}`;
        showtimes.set(key, { ...row });
        seen.add(row.slotKey);
        upserted++;
      }

      if (isFullSnapshot) {
        for (const row of showtimes.values()) {
          if (
            row.providerName === providerName &&
            row.dataSource === dataSource &&
            row.isActive &&
            row.showDate >= todayIst &&
            !seen.has(row.slotKey)
          ) {
            row.isActive = false;
            row.scheduleStatus = 'removed_from_feed';
            deactivated++;
          }
        }
      }

      for (const row of showtimes.values()) {
        if (
          row.providerName === providerName &&
          row.dataSource === dataSource &&
          row.isActive &&
          row.showDate < todayIst
        ) {
          row.isActive = false;
          row.scheduleStatus = 'expired';
          expired++;
        }
      }

      return { upserted, deactivated, expired };
    },
    async finishSyncRun({
      syncRunId,
      providerName,
      status,
      recordsRead,
      recordsUpserted,
      recordsDeactivated,
      errorCount,
      errorSummary,
      cursorState,
      nextBackoffMs,
    }) {
      const run = syncRuns.find((r) => r.id === syncRunId);
      if (run) {
        run.status = status;
        run.records_read = recordsRead;
        run.records_upserted = recordsUpserted;
        run.records_deactivated = recordsDeactivated;
        run.error_count = errorCount;
        run.error_summary = errorSummary;
        run.cursor_state = cursorState;
      }
      const reg = registry.get(providerName);
      if (reg) {
        if (status === 'succeeded' || status === 'partial') {
          reg.last_success_at = new Date().toISOString();
          reg.consecutive_failures = 0;
          reg.backoff_until = null;
        } else {
          reg.consecutive_failures += 1;
          reg.backoff_until =
            nextBackoffMs > 0 ? new Date(Date.now() + nextBackoffMs).toISOString() : null;
        }
      }
    },
  };
}

function makeSyntheticConnector(overrides = {}) {
  return {
    providerName: 'synthetic-test-provider',
    dataSource: 'provider',
    displayName: 'Synthetic Test Fixture',
    capabilities: {
      hasMetadata: false,
      hasShowtimes: true,
      hasBasePrice: true,
      hasConvenienceFee: false,
      hasTaxes: false,
      hasDeepLink: true,
    },
    attributionUrl: 'https://example.invalid/attribution',
    fetchSnapshot: async () => ({
      isFullSnapshot: true,
      showtimes: [],
    }),
    ...overrides,
  };
}

async function main() {
  const results = [];
  const errors = [];
  const pass = (label, detail) => results.push({ label, detail });

  // 1. Contract validation, HTTPS bookingUrl & secret redaction
  assert(validateConnector(makeSyntheticConnector()) === true, 'Valid connector rejected', errors);
  assert(sanitizeBookingUrl('https://partner.example/book?id=1') === 'https://partner.example/book?id=1', 'Valid HTTPS URL rejected', errors);
  assert(sanitizeBookingUrl('http://insecure.example/book') === null, 'HTTP bookingUrl must be rejected', errors);
  assert(sanitizeBookingUrl('javascript:alert(1)') === null, 'javascript: URL must be rejected', errors);
  const redacted = sanitizeErrorMessage(
    'Failed connecting to postgres://admin:supersecret@db.host/app with Bearer tok_live_123456 api_key=abc999'
  );
  assert(
    !redacted.includes('supersecret') &&
      !redacted.includes('tok_live_123456') &&
      !redacted.includes('abc999'),
    `Error redaction leaked secret: ${redacted}`,
    errors
  );
  assert(isRetryableError({ status: 429 }) === true && isRetryableError({ status: 401 }) === false, 'Retryable classification failed', errors);
  pass('Sync Contracts & Security', 'HTTPS-only URLs, secret redaction, connector & retry classification');

  // 2. Normalizer honesty rules (NEVER coerce missing fee/tax to 0!)
  const pFull = normalizePricing({ basePricePaise: 24000, convenienceFeePaise: 5600, taxPaise: 1008, finalPayablePaise: 30608 });
  assert(pFull.pricingCompleteness === 'full' && pFull.finalPayablePaise === 30608, 'Full pricing failed', errors);

  const pBaseOnly = normalizePricing({ basePricePaise: 25000, convenienceFeePaise: null, taxPaise: undefined });
  assert(
    pBaseOnly.pricingCompleteness === 'base_only' &&
      pBaseOnly.basePricePaise === 25000 &&
      pBaseOnly.convenienceFeePaise === null &&
      pBaseOnly.taxPaise === null &&
      pBaseOnly.finalPayablePaise === null,
    'Missing fee/tax must stay NULL (base_only), never 0',
    errors
  );

  const pNone = normalizePricing(null);
  assert(
    pNone.pricingCompleteness === 'none' &&
      pNone.basePricePaise === null &&
      pNone.convenienceFeePaise === null &&
      pNone.taxPaise === null &&
      pNone.finalPayablePaise === null,
    'Missing pricing object must normalize to none with NULLs',
    errors
  );

  let badSumThrew = false;
  try {
    normalizePricing({ basePricePaise: 24000, convenienceFeePaise: 2000, taxPaise: 360, finalPayablePaise: 99999 });
  } catch {
    badSumThrew = true;
  }
  assert(badSumThrew, 'Mismatched finalPayablePaise must throw ValidationError', errors);

  const fmt = normalizeFormat('IMAX 3D');
  const fmt3d = normalizeFormat('3D');
  const fmtScreenX = normalizeFormat('ScreenX');
  const fmtOnyx = normalizeFormat('Samsung Onyx');
  const fmtIce = normalizeFormat('ICE Theater');
  const fmtUnknown = normalizeFormat('Mystery Screen 9000');
  assert(fmt.format === '3D IMAX' && fmt.rawFormat === 'IMAX 3D' && fmt.warning === null, 'IMAX 3D normalization must yield 3D IMAX without warning', errors);
  assert(fmt3d.format === '3D' && fmt3d.rawFormat === '3D' && fmt3d.warning === null, '3D must be preserved as 3D, never mapped to 2D', errors);
  assert(fmtScreenX.format === 'ScreenX' && fmtOnyx.format === 'Onyx' && fmtIce.format === 'ICE', 'ScreenX/Onyx/ICE formats must be preserved', errors);
  assert(fmtUnknown.format === '2D' && fmtUnknown.rawFormat === 'Mystery Screen 9000' && Boolean(fmtUnknown.warning), 'Unknown format warning/rawFormat failed', errors);

  // Provider availability honesty: missing/unrecognized -> 'unknown', 'sold_out' preserved
  const providerMissingAvail = normalizeShowtimeRecord(
    {
      externalId: 'p-avail-1',
      cityKey: 'delhi',
      movieKey: 'kaveri-gold',
      cinemaKey: 'del-cp-regal',
      language: 'Tamil',
      startsAt: '2026-12-21T14:00:00Z',
      format: '3D',
      pricing: { basePricePaise: 25000 },
    },
    { providerName: 'partner-x', dataSource: 'provider' }
  );
  assert(
    providerMissingAvail.record.availability === 'unknown' &&
      providerMissingAvail.record.format === '3D' &&
      providerMissingAvail.record.pricingCompleteness === 'base_only',
    'Provider missing availability must default to "unknown" and preserve "3D"',
    errors
  );

  const providerSoldOut = normalizeShowtimeRecord(
    {
      externalId: 'p-avail-2',
      cityKey: 'delhi',
      movieKey: 'kaveri-gold',
      cinemaKey: 'del-cp-regal',
      language: 'Tamil',
      startsAt: '2026-12-21T14:00:00Z',
      availability: 'sold_out',
      pricing: { basePricePaise: 25000 },
    },
    { providerName: 'partner-x', dataSource: 'provider' }
  );
  assert(providerSoldOut.record.availability === 'sold_out', 'sold_out availability must be preserved verbatim', errors);

  const providerUnknownAvail = normalizeShowtimeRecord(
    {
      externalId: 'p-avail-3',
      cityKey: 'delhi',
      movieKey: 'kaveri-gold',
      cinemaKey: 'del-cp-regal',
      language: 'Tamil',
      startsAt: '2026-12-21T14:00:00Z',
      availability: 'almost_maybe_full',
      pricing: { basePricePaise: 25000 },
    },
    { providerName: 'partner-x', dataSource: 'provider' }
  );
  assert(
    providerUnknownAvail.record.availability === 'unknown' &&
      providerUnknownAvail.warnings.some((w) => w.includes('almost_maybe_full')),
    'Unrecognized provider availability must map to "unknown" with warning',
    errors
  );

  const demoDefaultAvail = normalizeShowtimeRecord(
    {
      externalId: 'd-avail-1',
      cityKey: 'delhi',
      movieKey: 'kaveri-gold',
      cinemaKey: 'del-cp-regal',
      language: 'Tamil',
      startsAt: '2026-12-21T14:00:00Z',
      pricing: { basePricePaise: 20000, convenienceFeePaise: 2000, taxPaise: 360 },
    },
    { providerName: 'demo', dataSource: 'demo' }
  );
  assert(demoDefaultAvail.record.availability === 'available', 'Demo default availability must remain "available"', errors);

  let demoIncompleteThrew = false;
  try {
    normalizeShowtimeRecord(
      {
        externalId: 'd1',
        cityKey: 'delhi',
        movieKey: 'kaveri-gold',
        cinemaKey: 'del-cp-regal',
        language: 'Tamil',
        startsAt: '2026-12-21T14:00:00Z',
        pricing: { basePricePaise: 20000 },
      },
      { providerName: 'demo', dataSource: 'demo' }
    );
  } catch {
    demoIncompleteThrew = true;
  }
  assert(demoIncompleteThrew, 'Demo record with incomplete pricing must be rejected', errors);
  pass('Sync Normalizer', 'full/base_only/none honesty, sum guard, rawFormat mapping, demo strictness');

  // 3. Rate limiter & exponential backoff
  assert(
    computeBackoffMs(0, { baseMs: 100, maxMs: 1000 }) === 100 &&
      computeBackoffMs(1, { baseMs: 100, maxMs: 1000 }) === 200 &&
      computeBackoffMs(5, { baseMs: 100, maxMs: 1000 }) === 1000,
    'Exponential backoff cap failed',
    errors
  );
  const limiter = createRateLimiter({ minIntervalMs: 25 });
  const t0 = Date.now();
  await limiter.wait();
  await limiter.wait();
  assert(Date.now() - t0 >= 20, 'Rate limiter did not enforce minimum interval', errors);
  const aborted = new AbortController();
  aborted.abort();
  let limiterAborted = false;
  try {
    await limiter.wait(aborted.signal);
  } catch (e) {
    limiterAborted = e?.name === 'AbortError';
  }
  assert(limiterAborted, 'Rate limiter did not honor AbortSignal', errors);
  pass('Rate Limiter & Backoff', 'Spacing, AbortSignal cancellation, exponential backoff cap verified');

  // 4. Locking, retries, backoff gate, secret redaction & fail-fast
  const store = createInMemorySyncStore();
  let transientCalls = 0;
  const retryConnector = makeSyntheticConnector({
    providerName: 'synthetic-retry',
    fetchSnapshot: async () => {
      transientCalls++;
      if (transientCalls < 3) {
        const err = new Error('HTTP 503 temporary upstream outage Bearer secret_tok_999');
        err.status = 503;
        throw err;
      }
      return {
        isFullSnapshot: true,
        nextCursor: { page: 2 },
        showtimes: [
          {
            externalId: 's1',
            slotKey: 'shared-slot',
            cityKey: 'delhi',
            movieKey: 'kaveri-gold',
            cinemaKey: 'del-cp-regal',
            language: 'Tamil',
            startsAt: '2026-12-21T14:00:00Z',
            format: 'Dolby Atmos 3D',
            bookingUrl: 'https://partner.example/s1',
            pricing: { basePricePaise: 25000, convenienceFeePaise: 3000, taxPaise: 540 },
          },
        ],
      };
    },
  });

  const rRetry = await runProviderSync({
    connector: retryConnector,
    store,
    options: { maxRetries: 2, retryBackoffBaseMs: 5, todayIst: '2026-12-21' },
  });
  assert(
    rRetry.status === 'succeeded' && rRetry.attempts === 3 && rRetry.recordsUpserted === 1,
    `Retry sync failed: ${JSON.stringify(rRetry)}`,
    errors
  );

  // Overlapping lock test
  const heldLock = await store.acquireLock('synthetic-retry', 'provider', 'other-worker');
  const rLocked = await runProviderSync({
    connector: retryConnector,
    store,
    options: { todayIst: '2026-12-21' },
  });
  await heldLock.release();
  assert(rLocked.status === 'skipped_locked', 'Concurrent lock did not skip overlapping run', errors);

  // Permanent 401 failure sets backoff & redacts secret without retrying
  let authCalls = 0;
  const authFailConnector = makeSyntheticConnector({
    providerName: 'synthetic-auth-fail',
    fetchSnapshot: async () => {
      authCalls++;
      const err = new Error('Unauthorized api_key=real_secret_abc');
      err.status = 401;
      throw err;
    },
  });
  const rFail = await runProviderSync({
    connector: authFailConnector,
    store,
    options: { maxRetries: 3, backoffBaseMs: 60_000, todayIst: '2026-12-21' },
  });
  assert(
    rFail.status === 'failed' && authCalls === 1 && !rFail.error.includes('real_secret_abc'),
    `401 should fail fast & redact secret: ${JSON.stringify(rFail)}`,
    errors
  );
  const rBackoff = await runProviderSync({
    connector: authFailConnector,
    store,
    options: { todayIst: '2026-12-21' },
  });
  assert(rBackoff.status === 'skipped_backoff', 'Backoff window did not skip repeated failing sync', errors);
  pass('Sync Runner Resilience', 'Retry recovery, lock skip, 401 fail-fast, secret redaction & backoff gate');

  // 5. Multi-provider coexistence, demo isolation, removed_from_feed & past-date expiry
  const seedDemoRow = {
    slotKey: 'shared-slot',
    showDate: '2026-12-21',
    isActive: true,
    scheduleStatus: 'scheduled',
    dataSource: 'demo',
    providerName: 'demo-seed',
  };
  store.showtimes.set('demo|demo-seed|shared-slot', seedDemoRow);

  // Second provider writes the SAME slotKey as base_only (missing fees stay NULL)
  const providerB = makeSyntheticConnector({
    providerName: 'synthetic-provider-b',
    fetchSnapshot: async () => ({
      isFullSnapshot: true,
      showtimes: [
        {
          externalId: 'pb-1',
          slotKey: 'shared-slot',
          cityKey: 'delhi',
          movieKey: 'kaveri-gold',
          cinemaKey: 'del-cp-regal',
          language: 'Tamil',
          startsAt: '2026-12-21T14:00:00Z',
          pricing: { basePricePaise: 26000 },
        },
        {
          externalId: 'pb-old',
          slotKey: 'past-slot',
          cityKey: 'delhi',
          movieKey: 'kaveri-gold',
          cinemaKey: 'del-cp-regal',
          language: 'Tamil',
          showDate: '2026-12-19',
          startsAt: '2026-12-19T14:00:00Z',
          pricing: { basePricePaise: 21000 },
        },
      ],
    }),
  });
  const rB = await runProviderSync({
    connector: providerB,
    store,
    options: { expectedDataSource: 'provider', todayIst: '2026-12-21' },
  });
  assert(
    rB.status === 'succeeded' && rB.recordsExpired === 1,
    `Provider B expiry failed: ${JSON.stringify(rB)}`,
    errors
  );

  // Full snapshot for provider B drops 'shared-slot' -> ONLY provider B's row becomes removed_from_feed
  const providerBEmpty = makeSyntheticConnector({
    providerName: 'synthetic-provider-b',
    fetchSnapshot: async () => ({ isFullSnapshot: true, showtimes: [] }),
  });
  const rB2 = await runProviderSync({
    connector: providerBEmpty,
    store,
    options: { expectedDataSource: 'provider', todayIst: '2026-12-21' },
  });
  assert(
    rB2.recordsDeactivated === 1 &&
      store.showtimes.get('demo|demo-seed|shared-slot').isActive === true &&
      store.showtimes.get('provider|synthetic-retry|shared-slot').isActive === true &&
      store.showtimes.get('provider|synthetic-provider-b|shared-slot').scheduleStatus === 'removed_from_feed',
    'Provider B deactivation must never affect demo or other provider rows',
    errors
  );

  // Strict expectedDataSource isolation guard
  let isolationRejected = false;
  try {
    await runProviderSync({
      connector: makeSyntheticConnector({ dataSource: 'demo', providerName: 'bad-demo' }),
      store,
      options: { expectedDataSource: 'provider' },
    });
  } catch {
    isolationRejected = true;
  }
  assert(isolationRejected, 'expectedDataSource mismatch must throw', errors);
  pass('Multi-Provider Isolation & Lifecycle', 'Same-slot coexistence, removed_from_feed, expiry & scope guard verified');

  console.log('--- CINECOMPARE SYNC FRAMEWORK TEST REPORT ---');
  for (const r of results) {
    console.log(`PASS  ${r.label} — ${r.detail}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
