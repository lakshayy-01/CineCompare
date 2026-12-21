import crypto from 'node:crypto';
import {
  isRetryableError,
  sanitizeErrorMessage,
  validateConnector,
} from './contracts.mjs';
import {
  getTodayIstDateKey,
  normalizeShowtimeRecord,
} from './normalizer.mjs';
import { computeBackoffMs, createRateLimiter, sleepWithSignal } from './rateLimiter.mjs';

function advisoryLockKey(providerName, dataSource) {
  return `cinecompare_sync:${dataSource}:${providerName}`;
}

/**
 * PostgreSQL-backed sync store using Phase 6C/6D tables, advisory locking,
 * lease metadata on sync_runs, multi-provider isolation, and expiry handling.
 */
export function createPostgresSyncStore(pool) {
  return {
    async getProviderState(providerName) {
      const res = await pool.query(
        `SELECT * FROM provider_registry WHERE provider_name = $1 LIMIT 1`,
        [providerName]
      );
      return res.rows[0] ?? null;
    },

    async upsertProviderRegistry(connector) {
      await pool.query(
        `INSERT INTO provider_registry (
           provider_name, data_source, is_demo, display_name, capabilities,
           ttl_minutes, is_enabled, attribution_text, attribution_url
         )
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
         ON CONFLICT (provider_name) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           capabilities = EXCLUDED.capabilities,
           ttl_minutes = EXCLUDED.ttl_minutes,
           attribution_text = EXCLUDED.attribution_text,
           attribution_url = EXCLUDED.attribution_url`,
        [
          connector.providerName,
          connector.dataSource,
          connector.dataSource === 'demo',
          connector.displayName,
          JSON.stringify(connector.capabilities),
          connector.ttlMinutes ?? 60,
          connector.isEnabled ?? true,
          connector.attributionText ?? null,
          connector.attributionUrl ?? null,
        ]
      );
    },

    async acquireLock(providerName, dataSource, lockOwner, leaseMinutes = 15) {
      const client = await pool.connect();
      const key = advisoryLockKey(providerName, dataSource);
      try {
        const lockRes = await client.query(
          `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
          [key]
        );
        if (!lockRes.rows[0]?.locked) {
          client.release();
          return null;
        }
        return {
          providerName,
          dataSource,
          lockOwner,
          leaseMinutes,
          async release() {
            try {
              await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [key]);
            } finally {
              client.release();
            }
          },
        };
      } catch (err) {
        client.release();
        throw err;
      }
    },

    async startSyncRun({ providerName, dataSource, syncScope, lockOwner, leaseMinutes = 15, cursorState = null }) {
      const res = await pool.query(
        `INSERT INTO sync_runs (
           provider_name, data_source, is_demo, sync_scope, status,
           lock_owner, lease_expires_at, cursor_state
         )
         VALUES ($1, $2, $3, $4, 'running', $5, NOW() + make_interval(mins => $6::int), $7::jsonb)
         RETURNING id`,
        [providerName, dataSource, dataSource === 'demo', syncScope, lockOwner, leaseMinutes, cursorState ? JSON.stringify(cursorState) : null]
      );
      await pool.query(
        `UPDATE provider_registry SET last_attempt_at = NOW() WHERE provider_name = $1`,
        [providerName]
      );
      return res.rows[0].id;
    },

    async applySnapshot({ providerName, dataSource, syncRunId, showtimes, isFullSnapshot, todayIst }) {
      const client = await pool.connect();
      const seenSlotKeys = [];
      let upserted = 0;
      let deactivated = 0;
      let expired = 0;

      try {
        await client.query('BEGIN');

        for (const st of showtimes) {
          const cityRes = await client.query(
            `SELECT id FROM cities WHERE city_key = $1 AND data_source = $2 LIMIT 1`,
            [st.cityKey, dataSource]
          );
          const movieRes = await client.query(
            `SELECT id FROM movies WHERE movie_key = $1 AND data_source = $2 LIMIT 1`,
            [st.movieKey, dataSource]
          );
          const cinemaRes = await client.query(
            `SELECT id, city_id FROM cinemas WHERE cinema_key = $1 AND data_source = $2 LIMIT 1`,
            [st.cinemaKey, dataSource]
          );
          const cityId = cityRes.rows[0]?.id;
          const movieId = movieRes.rows[0]?.id;
          const cinema = cinemaRes.rows[0];
          if (!cityId || !movieId || !cinema || cinema.city_id !== cityId) {
            continue;
          }

          const upRes = await client.query(
            `INSERT INTO showtimes (
               slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
               period, language, format, raw_format, screen_label, seat_tier,
               pricing_completeness, currency, base_price_paise, convenience_fee_paise,
               tax_paise, final_payable_paise, fee_source_note,
               availability, seats_note, booking_url, schedule_status, is_active,
               data_source, is_demo, provider_name, sync_run_id, fetched_at, last_seen_at
             )
             VALUES (
               $1, $2, $3, $4, $5::date, $6::timestamptz, $7,
               $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17,
               $18, $19, $20,
               $21, $22, $23, $24, $25,
               $26, $27, $28, $29, NOW(), NOW()
             )
             ON CONFLICT (slot_key, provider_name, data_source) DO UPDATE SET
               starts_at = EXCLUDED.starts_at,
               display_time = EXCLUDED.display_time,
               period = EXCLUDED.period,
               format = EXCLUDED.format,
               raw_format = EXCLUDED.raw_format,
               screen_label = EXCLUDED.screen_label,
               seat_tier = EXCLUDED.seat_tier,
               pricing_completeness = EXCLUDED.pricing_completeness,
               currency = EXCLUDED.currency,
               base_price_paise = EXCLUDED.base_price_paise,
               convenience_fee_paise = EXCLUDED.convenience_fee_paise,
               tax_paise = EXCLUDED.tax_paise,
               final_payable_paise = EXCLUDED.final_payable_paise,
               fee_source_note = EXCLUDED.fee_source_note,
               availability = EXCLUDED.availability,
               seats_note = EXCLUDED.seats_note,
               booking_url = EXCLUDED.booking_url,
               schedule_status = EXCLUDED.schedule_status,
               is_active = EXCLUDED.is_active,
               sync_run_id = EXCLUDED.sync_run_id,
               fetched_at = NOW(),
               last_seen_at = NOW()
             RETURNING id`,
            [
              st.slotKey,
              movieId,
              cinema.id,
              cityId,
              st.showDate,
              st.startsAt,
              st.displayTime,
              st.period,
              st.language,
              st.format,
              st.rawFormat,
              st.screenLabel,
              st.seatTier,
              st.pricingCompleteness,
              st.currency,
              st.basePricePaise,
              st.convenienceFeePaise,
              st.taxPaise,
              st.finalPayablePaise,
              st.feeSourceNote,
              st.availability,
              st.seatsNote,
              st.bookingUrl,
              st.scheduleStatus,
              st.isActive,
              dataSource,
              dataSource === 'demo',
              providerName,
              syncRunId,
            ]
          );

          await client.query(
            `INSERT INTO provider_external_ids (
               provider_name, data_source, entity_type, internal_id, external_id,
               match_method, is_active, last_seen_at
             )
             VALUES ($1, $2, 'showtime', $3, $4, 'exact', TRUE, NOW())
             ON CONFLICT (provider_name, data_source, entity_type, external_id) DO UPDATE SET
               internal_id = EXCLUDED.internal_id,
               is_active = TRUE,
               last_seen_at = NOW()`,
            [providerName, dataSource, upRes.rows[0].id, st.externalId]
          );

          seenSlotKeys.push(st.slotKey);
          upserted++;
        }

        // Only deactivate missing showtimes for THIS provider & data_source on full snapshots.
        if (isFullSnapshot) {
          const remRes = await client.query(
            `UPDATE showtimes
             SET is_active = FALSE,
                 schedule_status = 'removed_from_feed'
             WHERE provider_name = $1
               AND data_source = $2
               AND is_active = TRUE
               AND show_date >= $3::date
               AND NOT (slot_key = ANY($4::text[]))`,
            [providerName, dataSource, todayIst, seenSlotKeys]
          );
          deactivated += remRes.rowCount ?? 0;
        }

        // Expire past IST dates for THIS provider & data_source only.
        const expRes = await client.query(
          `UPDATE showtimes
           SET is_active = FALSE,
               schedule_status = 'expired'
           WHERE provider_name = $1
             AND data_source = $2
             AND is_active = TRUE
             AND show_date < $3::date`,
          [providerName, dataSource, todayIst]
        );
        expired += expRes.rowCount ?? 0;

        await client.query('COMMIT');
        return { upserted, deactivated, expired };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async finishSyncRun({ syncRunId, providerName, status, recordsRead, recordsUpserted, recordsDeactivated, errorCount, errorSummary, cursorState, nextBackoffMs }) {
      await pool.query(
        `UPDATE sync_runs
         SET status = $2,
             finished_at = NOW(),
             lease_expires_at = NULL,
             records_read = $3,
             records_upserted = $4,
             records_deactivated = $5,
             error_count = $6,
             error_summary = $7::jsonb,
             cursor_state = $8::jsonb
         WHERE id = $1`,
        [
          syncRunId,
          status,
          recordsRead,
          recordsUpserted,
          recordsDeactivated,
          errorCount,
          errorSummary ? JSON.stringify(errorSummary) : null,
          cursorState ? JSON.stringify(cursorState) : null,
        ]
      );

      if (status === 'succeeded' || status === 'partial') {
        await pool.query(
          `UPDATE provider_registry
           SET last_success_at = NOW(),
               consecutive_failures = 0,
               backoff_until = NULL
           WHERE provider_name = $1`,
          [providerName]
        );
      } else {
        await pool.query(
          `UPDATE provider_registry
           SET consecutive_failures = consecutive_failures + 1,
               backoff_until = CASE
                 WHEN $2::int > 0 THEN NOW() + make_interval(secs => ($2::double precision / 1000.0))
                 ELSE NULL
               END
           WHERE provider_name = $1`,
          [providerName, Math.max(0, Math.round(nextBackoffMs ?? 0))]
        );
      }
    },
  };
}

/**
 * Provider-independent ingestion runner:
 * - Enforces connector contract & strict demo/provider isolation
 * - Respects provider enablement & failure backoff windows
 * - Uses advisory locking to block concurrent runs for the same provider
 * - Applies rate limiting, retries with exponential backoff, and secret redaction
 * - Records every execution in sync_runs without ever leaking credentials
 */
export async function runProviderSync({ connector, store, options = {} }) {
  validateConnector(connector);

  if (options.expectedDataSource && connector.dataSource !== options.expectedDataSource) {
    throw new Error(
      `Data source isolation violation: expected "${options.expectedDataSource}", got "${connector.dataSource}" from "${connector.providerName}".`
    );
  }

  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => new Date();
  const now = nowFn();
  const todayIst = options.todayIst ?? getTodayIstDateKey(now);
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : 2;
  const backoffBaseMs = options.backoffBaseMs ?? 250;
  const backoffMaxMs = options.backoffMaxMs ?? 30_000;
  const retryBackoffBaseMs = options.retryBackoffBaseMs ?? 50;
  const force = Boolean(options.force);
  const syncScope = options.syncScope ?? 'showtimes';
  const lockOwner = options.lockOwner ?? `runner-${crypto.randomBytes(6).toString('hex')}`;
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ minIntervalMs: options.minIntervalMs ?? 0 });

  await store.upsertProviderRegistry(connector);
  const state = await store.getProviderState(connector.providerName);

  // Refuse mismatched data_source against existing registry entry
  if (state && state.data_source !== connector.dataSource) {
    throw new Error(
      `Provider "${connector.providerName}" is registered as data_source="${state.data_source}", cannot sync as "${connector.dataSource}".`
    );
  }

  if (state && state.is_enabled === false && !force) {
    return { status: 'skipped_disabled', providerName: connector.providerName, warnings: [] };
  }

  if (state?.backoff_until && !force) {
    const backoffUntilMs = new Date(state.backoff_until).getTime();
    if (Number.isFinite(backoffUntilMs) && backoffUntilMs > now.getTime()) {
      return {
        status: 'skipped_backoff',
        providerName: connector.providerName,
        backoffUntil: new Date(backoffUntilMs).toISOString(),
        warnings: [],
      };
    }
  }

  const lock = await store.acquireLock(connector.providerName, connector.dataSource, lockOwner, options.leaseMinutes ?? 15);
  if (!lock) {
    return { status: 'skipped_locked', providerName: connector.providerName, warnings: [] };
  }

  let syncRunId = null;
  let attempts = 0;
  const warnings = [];

  try {
    syncRunId = await store.startSyncRun({
      providerName: connector.providerName,
      dataSource: connector.dataSource,
      syncScope,
      lockOwner,
      leaseMinutes: options.leaseMinutes ?? 15,
      cursorState: options.cursor ?? null,
    });

    let snapshot = null;
    let lastError = null;

    while (attempts <= maxRetries) {
      attempts++;
      try {
        await rateLimiter.wait(options.signal);
        snapshot = await connector.fetchSnapshot({
          cursor: options.cursor ?? null,
          signal: options.signal,
        });
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (!isRetryableError(err) || attempts > maxRetries || options.signal?.aborted) {
          break;
        }
        const delayMs = computeBackoffMs(attempts - 1, {
          baseMs: retryBackoffBaseMs,
          maxMs: options.retryBackoffMaxMs ?? 5000,
          jitterRatio: options.jitterRatio ?? 0,
        });
        await sleepWithSignal(delayMs, options.signal);
      }
    }

    if (lastError || !snapshot) {
      const nextFailures = (state?.consecutive_failures ?? 0);
      const nextBackoffMs = computeBackoffMs(nextFailures, {
        baseMs: backoffBaseMs,
        maxMs: backoffMaxMs,
        jitterRatio: 0,
      });
      const safeMsg = sanitizeErrorMessage(lastError?.message ?? 'Connector returned empty snapshot.');
      await store.finishSyncRun({
        syncRunId,
        providerName: connector.providerName,
        status: 'failed',
        recordsRead: 0,
        recordsUpserted: 0,
        recordsDeactivated: 0,
        errorCount: 1,
        errorSummary: {
          code: String(lastError?.code ?? lastError?.name ?? 'SYNC_ERROR'),
          message: safeMsg,
          attempts,
        },
        cursorState: options.cursor ?? null,
        nextBackoffMs,
      });
      return {
        status: 'failed',
        syncRunId,
        providerName: connector.providerName,
        attempts,
        error: safeMsg,
        warnings,
      };
    }

    const rawShowtimes = Array.isArray(snapshot.showtimes) ? snapshot.showtimes : [];
    const normalizedShowtimes = [];
    const recordErrors = [];

    for (const raw of rawShowtimes) {
      try {
        const { record, warnings: rowWarnings } = normalizeShowtimeRecord(raw, {
          providerName: connector.providerName,
          dataSource: connector.dataSource,
        });
        normalizedShowtimes.push(record);
        warnings.push(...rowWarnings);
      } catch (err) {
        recordErrors.push(sanitizeErrorMessage(err.message));
      }
    }

    const applied = await store.applySnapshot({
      providerName: connector.providerName,
      dataSource: connector.dataSource,
      syncRunId,
      showtimes: normalizedShowtimes,
      isFullSnapshot: Boolean(snapshot.isFullSnapshot),
      todayIst,
    });

    const finalStatus = recordErrors.length > 0 && normalizedShowtimes.length > 0
      ? 'partial'
      : recordErrors.length > 0 && rawShowtimes.length > 0
        ? 'failed'
        : 'succeeded';

    const nextBackoffMs =
      finalStatus === 'failed'
        ? computeBackoffMs(state?.consecutive_failures ?? 0, {
            baseMs: backoffBaseMs,
            maxMs: backoffMaxMs,
            jitterRatio: 0,
          })
        : 0;

    await store.finishSyncRun({
      syncRunId,
      providerName: connector.providerName,
      status: finalStatus,
      recordsRead: rawShowtimes.length,
      recordsUpserted: applied.upserted,
      recordsDeactivated: applied.deactivated + applied.expired,
      errorCount: recordErrors.length,
      errorSummary: recordErrors.length > 0 ? { sampleErrors: recordErrors.slice(0, 5) } : null,
      cursorState: snapshot.nextCursor ?? null,
      nextBackoffMs,
    });

    return {
      status: finalStatus,
      syncRunId,
      providerName: connector.providerName,
      attempts,
      recordsRead: rawShowtimes.length,
      recordsUpserted: applied.upserted,
      recordsDeactivated: applied.deactivated,
      recordsExpired: applied.expired,
      errorCount: recordErrors.length,
      warnings,
      nextCursor: snapshot.nextCursor ?? null,
    };
  } finally {
    await lock.release();
  }
}
