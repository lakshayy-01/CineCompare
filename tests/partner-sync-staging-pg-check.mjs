/**
 * Live PostgreSQL 16 integration tests for CineCompare Phase 8B.2:
 * Partner Sync Staging Pipeline.
 *
 * Requires DATABASE_URL pointing to a migrated PostgreSQL 16 database
 * (runs in GitHub Actions `verify-postgres` job).
 *
 * Verifies against REAL PostgreSQL 16:
 *   1. Real SAVEPOINT and ROLLBACK TO SAVEPOINT isolation (incl. genuine PG trigger error).
 *   2. Duplicate pending submission partial unique index (23505) & self-approval CHECK (23514).
 *   3. Concurrent cross-cinema slot ownership serialization via real pg_advisory_xact_lock.
 *   4. Approval-time ownership conflict protection in partnerService.reviewSubmission().
 *   5. Failed transaction outer ROLLBACK and out-of-tx sync_runs persistence + post-COMMIT safety.
 *   6. Real PostgreSQL audit failure rollback inside savepoint (AUDIT_LOG_ERROR) & MISSING_AUDIT_LOG gate.
 */
import crypto from 'node:crypto';
import { createAuditLogService } from '../server/auth/auditLog.mjs';
import { createDbPool } from '../server/db/client.mjs';
import { createCinemaDbRepository } from '../server/db/repository.mjs';
import { createPartnerConnectorRegistry } from '../server/partners/connectorBase.mjs';
import { createPartnerIntegrationService } from '../server/partners/integrationService.mjs';
import { createPartnerService } from '../server/partners/partnerService.mjs';
import { DRY_RUN_BANNER, stagePartnerSync } from '../server/partners/stagingSync.mjs';

const TEST_ENV_VAR = 'CINECOMPARE_PARTNER_PG_TEST_KEY';
const TEST_SECRET = 'SYNTHETIC_PG_TEST_SECRET_8B2_NEVER_LEAK';
const TEST_PROVIDER = 'pg-stage-test-partner';
const PUBLIC_IP = '93.184.216.34';
const BASE_URL = 'https://pg-stage-test.example.com/v1';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

async function assertRejectsCode(fn, expectedCode, label, errors) {
  try {
    await fn();
    errors.push(`${label}: expected error code ${expectedCode}, but resolved`);
  } catch (err) {
    if (err?.code !== expectedCode) {
      errors.push(`${label}: expected code ${expectedCode}, got ${err?.code ?? err?.message}`);
    }
  }
}

function makeShowtime(cinemaKey, movieKey, slotKey, overrides = {}) {
  return {
    cinemaKey,
    movieKey,
    slotKey,
    showDate: '2026-12-31',
    displayTime: '07:30 PM',
    language: 'Hindi',
    format: '3D',
    seatTier: 'Prime',
    pricing: { basePricePaise: 32000 },
    ...overrides,
  };
}

function makeRegistry(showtimesByCall) {
  const reg = createPartnerConnectorRegistry();
  let calls = 0;
  reg.register({
    providerName: TEST_PROVIDER,
    displayName: 'PG Stage Test Partner',
    dataSource: 'provider',
    integrationMode: 'pull_api',
    requiresManualReview: true,
    capabilities: { hasShowtimes: true },
    probe: async () => ({ ok: true }),
    fetchSnapshot: async () => {
      const idx = calls++;
      const rows =
        typeof showtimesByCall === 'function' ? await showtimesByCall(idx) : showtimesByCall;
      return { showtimes: rows };
    },
  });
  return reg;
}

async function runLivePgTests() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.log('SKIP  PG Live Staging Integration — DATABASE_URL not set');
    return;
  }

  const pool = createDbPool({ max: 6 });
  const results = [];
  const errors = [];
  const runTag = crypto.randomBytes(4).toString('hex');
  const testEnv = { [TEST_ENV_VAR]: TEST_SECRET };
  const httpClientOptions = { dnsLookup: async () => [{ address: PUBLIC_IP, family: 4 }] };

  const cityKey = `pg8b2-city-${runTag}`;
  const movieKey = `pg8b2-movie-${runTag}`;
  const cinemaAKey = `pg8b2-cin-a-${runTag}`;
  const cinemaBKey = `pg8b2-cin-b-${runTag}`;
  const dummyHash = `$scrypt$16384$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}`;

  let adminId = null;
  let reviewerId = null;
  const extraAdminUserIds = [];
  let cityId = null;
  let movieId = null;
  let cinemaAId = null;
  let cinemaBId = null;
  let demoOnlyCityId = null;
  let demoOnlyCinemaId = null;
  let integrationId = null;
  let triggerCreated = false;
  const triggerFnName = `fn_pg8b2_fail_slot_${runTag}`;
  const triggerName = `trg_pg8b2_fail_slot_${runTag}`;
  const spBoomSlot = `pg8b2-sp-boom-${runTag}`;

  try {
    // Seed isolated test actors & provider entities
    adminId = (
      await pool.query(
        `INSERT INTO admin_users (email, display_name, password_hash, role, is_active)
         VALUES ($1, 'PG8B2 Admin', $2, 'admin', TRUE)
         RETURNING id`,
        [`pg8b2-admin-${runTag}@cinecompare.test`, dummyHash]
      )
    ).rows[0].id;

    reviewerId = (
      await pool.query(
        `INSERT INTO admin_users (email, display_name, password_hash, role, is_active)
         VALUES ($1, 'PG8B2 Reviewer', $2, 'reviewer', TRUE)
         RETURNING id`,
        [`pg8b2-reviewer-${runTag}@cinecompare.test`, dummyHash]
      )
    ).rows[0].id;

    cityId = (
      await pool.query(
        `INSERT INTO cities (city_key, name, state, lat, lng, data_source, is_demo, provider_name)
         VALUES ($1, 'PG Test City', 'Haryana', 28.4595, 77.0266, 'provider', FALSE, $2)
         RETURNING id`,
        [cityKey, TEST_PROVIDER]
      )
    ).rows[0].id;

    movieId = (
      await pool.query(
        `INSERT INTO movies (
           movie_key, slug, title, primary_language, release_date, release_status,
           data_source, is_demo, provider_name
         )
         VALUES ($1, $2, 'PG Test Film', 'Hindi', '2026-12-15', 'now_showing', 'provider', FALSE, $3)
         RETURNING id`,
        [movieKey, `pg8b2-film-${runTag}`, TEST_PROVIDER]
      )
    ).rows[0].id;

    cinemaAId = (
      await pool.query(
        `INSERT INTO cinemas (
           cinema_key, city_id, name, area, lat, lng,
           data_source, source_type, is_demo, provider_name
         )
         VALUES ($1, $2, 'PG Cinema A', 'Cyber Hub', 28.4946, 77.0887, 'provider', 'external_provider', FALSE, $3)
         RETURNING id`,
        [cinemaAKey, cityId, TEST_PROVIDER]
      )
    ).rows[0].id;

    cinemaBId = (
      await pool.query(
        `INSERT INTO cinemas (
           cinema_key, city_id, name, area, lat, lng,
           data_source, source_type, is_demo, provider_name
         )
         VALUES ($1, $2, 'PG Cinema B', 'Golf Course', 28.451, 77.097, 'provider', 'external_provider', FALSE, $3)
         RETURNING id`,
        [cinemaBKey, cityId, TEST_PROVIDER]
      )
    ).rows[0].id;

    const auditLog = createAuditLogService({ pool });
    const integrationService = createPartnerIntegrationService({ pool, auditLog, env: testEnv });
    const partnerService = createPartnerService({ pool, auditLog });

    const integration = await integrationService.createIntegration({
      payload: {
        providerName: TEST_PROVIDER,
        displayName: 'PG Stage Test Partner',
        integrationMode: 'pull_api',
        baseUrl: BASE_URL,
        authScheme: 'bearer_env',
        credentialEnvVar: TEST_ENV_VAR,
        commercialAgreementVerified: true,
        isEnabled: true,
      },
      actor: { id: adminId, email: `pg8b2-admin-${runTag}@cinecompare.test`, role: 'admin' },
    });
    integrationId = integration.id;

    // ------------------------------------------------------------------
    // Test 0: Dry-run performs zero writes against live PostgreSQL 16
    // ------------------------------------------------------------------
    {
      const beforeSubs = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM partner_submissions WHERE cinema_id IN ($1, $2)`, [cinemaAId, cinemaBId])).rows[0].c
      );
      const beforeRuns = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM sync_runs WHERE provider_name = $1`, [TEST_PROVIDER])).rows[0].c
      );
      const beforeAudits = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM admin_audit_logs WHERE actor_user_id = $1`, [adminId])).rows[0].c
      );

      const dryRes = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          makeShowtime(cinemaAKey, movieKey, `pg8b2-dry-${runTag}`),
        ]),
        pool,
        auditLog,
        env: testEnv,
        httpClientOptions,
        options: { dryRun: true },
      });

      const afterSubs = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM partner_submissions WHERE cinema_id IN ($1, $2)`, [cinemaAId, cinemaBId])).rows[0].c
      );
      const afterRuns = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM sync_runs WHERE provider_name = $1`, [TEST_PROVIDER])).rows[0].c
      );
      const afterAudits = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM admin_audit_logs WHERE actor_user_id = $1`, [adminId])).rows[0].c
      );
      const intRow = (
        await pool.query(`SELECT last_sync_at FROM partner_integrations WHERE id = $1`, [integrationId])
      ).rows[0];

      assert(dryRes.banner === DRY_RUN_BANNER && dryRes.wouldStage === 1 && dryRes.recordsStaged === 0, 'Live PG dry-run banner/counts mismatch', errors);
      assert(afterSubs === beforeSubs && afterRuns === beforeRuns && afterAudits === beforeAudits && intRow.last_sync_at === null, 'Live PG dry-run performed unexpected DB write', errors);
      results.push('PG Live Dry-Run — zero writes to partner_submissions, sync_runs, admin_audit_logs, or partner_integrations');
    }

    // ------------------------------------------------------------------
    // Test 1: Real SAVEPOINT & ROLLBACK TO SAVEPOINT with genuine PG error
    // ------------------------------------------------------------------
    {
      await pool.query(`
        CREATE OR REPLACE FUNCTION ${triggerFnName}() RETURNS TRIGGER AS $$
        BEGIN
          IF NEW.target_slot_key = '${spBoomSlot}' THEN
            RAISE EXCEPTION 'simulated PG trigger failure for savepoint test' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await pool.query(`
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON partner_submissions
        FOR EACH ROW EXECUTE FUNCTION ${triggerFnName}();
      `);
      triggerCreated = true;

      const spOk1 = `pg8b2-sp-ok1-${runTag}`;
      const spOk2 = `pg8b2-sp-ok2-${runTag}`;
      const res = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          makeShowtime(cinemaAKey, movieKey, spOk1),
          makeShowtime(cinemaAKey, movieKey, spBoomSlot),
          makeShowtime(cinemaAKey, movieKey, spOk2),
        ]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });

      const persistedSlots = (
        await pool.query(
          `SELECT target_slot_key, status FROM partner_submissions
            WHERE cinema_id = $1 AND target_slot_key = ANY($2::text[])
            ORDER BY target_slot_key`,
          [cinemaAId, [spOk1, spBoomSlot, spOk2]]
        )
      ).rows;

      assert(
        res.status === 'partial' && res.recordsStaged === 2 && res.dbErrorCount === 1 && res.publishedCount === 0,
        `Savepoint batch expected partial(2 staged, 1 dbError), got ${JSON.stringify(res)}`,
        errors
      );
      assert(
        persistedSlots.length === 2 &&
          persistedSlots.every((r) => r.status === 'pending') &&
          !persistedSlots.some((r) => r.target_slot_key === spBoomSlot),
        `Expected only spOk1 & spOk2 pending after ROLLBACK TO SAVEPOINT, got ${JSON.stringify(persistedSlots)}`,
        errors
      );
      results.push('PG Live SAVEPOINT — genuine P0001 trigger failure rolled back cleanly without aborting sibling rows');
    }

    // ------------------------------------------------------------------
    // Test 2: Duplicate pending unique index (23505) & self-approval CHECK (23514)
    // ------------------------------------------------------------------
    {
      const dupSlot = `pg8b2-dup-${runTag}`;
      const first = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([makeShowtime(cinemaAKey, movieKey, dupSlot)]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      const second = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([makeShowtime(cinemaAKey, movieKey, dupSlot)]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });

      // Confirm PostgreSQL engine itself throws 23505 on idx_partner_submissions_unique_pending
      let pg23505 = false;
      try {
        await pool.query(
          `INSERT INTO partner_submissions (
             cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
             target_slot_key, proposed_payload, status
           )
           VALUES ($1, $2, 'provider', $3, 'showtime_upsert', $4, '{}'::jsonb, 'pending')`,
          [cinemaAId, cityId, adminId, dupSlot]
        );
      } catch (err) {
        pg23505 = err?.code === '23505';
      }

      // Confirm PostgreSQL engine itself throws 23514 on partner_submissions_no_self_approval_chk
      let pgSelfApproval23514 = false;
      try {
        await pool.query(
          `UPDATE partner_submissions
              SET status = 'approved',
                  reviewed_by_user_id = submitted_by_user_id,
                  reviewed_at = NOW(),
                  published_at = NOW()
            WHERE cinema_id = $1 AND target_slot_key = $2 AND status = 'pending'`,
          [cinemaAId, dupSlot]
        );
      } catch (err) {
        pgSelfApproval23514 = err?.code === '23514';
      }

      assert(first.recordsStaged === 1 && second.recordsStaged === 0 && second.duplicatesSkipped === 1, 'Duplicate pending submission should be skipped on 2nd run', errors);
      assert(pg23505, 'PostgreSQL must enforce idx_partner_submissions_unique_pending with code 23505', errors);
      assert(pgSelfApproval23514, 'PostgreSQL must enforce partner_submissions_no_self_approval_chk with code 23514', errors);
      results.push('PG Live Constraints — unique pending index (23505) & no-self-approval CHECK (23514) enforced');
    }

    // ------------------------------------------------------------------
    // Test 3: Concurrent cross-cinema slot ownership via real pg_advisory_xact_lock
    // ------------------------------------------------------------------
    {
      const raceSlot = `pg8b2-race-${runTag}`;
      const lockKey = `cinecompare_partner_slot:${raceSlot.toLowerCase()}`;
      const holder = await pool.connect();
      let racerSettled = false;

      try {
        await holder.query('BEGIN');
        await holder.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);

        const racerPromise = stagePartnerSync({
          integrationId,
          integrationService,
          connectorRegistry: makeRegistry([makeShowtime(cinemaBKey, movieKey, raceSlot)]),
          pool,
          auditLog,
          actor: { id: adminId },
          env: testEnv,
          httpClientOptions,
        }).then((r) => {
          racerSettled = true;
          return r;
        });

        // Prove racer is genuinely blocked on PostgreSQL's advisory lock
        await new Promise((r) => setTimeout(r, 200));
        assert(!racerSettled, 'Concurrent staging for same slot MUST block on pg_advisory_xact_lock', errors);

        // Cinema A commits pending submission for raceSlot while holding the lock
        await holder.query(
          `INSERT INTO partner_submissions (
             cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
             target_slot_key, proposed_payload, status
           )
           VALUES ($1, $2, 'provider', $3, 'showtime_upsert', $4, '{}'::jsonb, 'pending')`,
          [cinemaAId, cityId, adminId, raceSlot]
        );
        await holder.query('COMMIT');

        const racerRes = await racerPromise;
        const winners = (
          await pool.query(
            `SELECT cinema_id FROM partner_submissions WHERE target_slot_key = $1 AND status = 'pending'`,
            [raceSlot]
          )
        ).rows;

        assert(
          racerRes.status === 'failed' &&
            racerRes.recordsStaged === 0 &&
            racerRes.sampleInvalid?.[0]?.code === 'SLOT_OWNERSHIP_CONFLICT',
          `Concurrent Cinema B staging must fail with SLOT_OWNERSHIP_CONFLICT, got ${JSON.stringify(racerRes)}`,
          errors
        );
        assert(
          winners.length === 1 && winners[0].cinema_id === cinemaAId,
          `Only Cinema A should hold pending raceSlot, got ${JSON.stringify(winners)}`,
          errors
        );
      } finally {
        await holder.query('ROLLBACK').catch(() => {});
        holder.release();
      }
      results.push('PG Live Concurrency — pg_advisory_xact_lock blocks Cinema B until Cinema A commits & raises SLOT_OWNERSHIP_CONFLICT');
    }

    // ------------------------------------------------------------------
    // Test 4: Approval-time ownership conflict protection in reviewSubmission()
    // ------------------------------------------------------------------
    {
      const ownedSlot = `pg8b2-owned-${runTag}`;
      await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          makeShowtime(cinemaAKey, movieKey, ownedSlot, { pricing: { basePricePaise: 32000 } }),
        ]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      const subAId = (
        await pool.query(
          `SELECT id FROM partner_submissions WHERE cinema_id = $1 AND target_slot_key = $2 AND status = 'pending'`,
          [cinemaAId, ownedSlot]
        )
      ).rows[0].id;

      // Self-approval by adminId must fail
      await assertRejectsCode(
        () =>
          partnerService.reviewSubmission({
            submissionId: subAId,
            decision: 'approve',
            actor: { id: adminId, email: `pg8b2-admin-${runTag}@cinecompare.test`, displayName: 'PG8B2 Admin', role: 'admin' },
          }),
        'SELF_APPROVAL_FORBIDDEN',
        'reviewSubmission blocks self-approval',
        errors
      );

      // Independent reviewer approves Cinema A
      await partnerService.reviewSubmission({
        submissionId: subAId,
        decision: 'approve',
        actor: { id: reviewerId, email: `pg8b2-reviewer-${runTag}@cinecompare.test`, displayName: 'PG8B2 Reviewer', role: 'reviewer' },
      });

      // Simulate conflicting pending submission for Cinema B on the already-published slot
      const subBId = (
        await pool.query(
          `INSERT INTO partner_submissions (
             cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
             target_slot_key, proposed_payload, status
           )
           VALUES ($1, $2, 'provider', $3, 'showtime_upsert', $4, $5::jsonb, 'pending')
           RETURNING id`,
          [
            cinemaBId,
            cityId,
            adminId,
            ownedSlot,
            JSON.stringify({
              movieId,
              showDate: '2026-12-31',
              displayTime: '09:00 PM',
              language: 'Hindi',
              format: '2D',
              seatTier: 'Classic',
              availability: 'unknown',
              pricing: { basePricePaise: 9900 },
            }),
          ]
        )
      ).rows[0].id;

      await assertRejectsCode(
        () =>
          partnerService.reviewSubmission({
            submissionId: subBId,
            decision: 'approve',
            actor: { id: reviewerId, email: `pg8b2-reviewer-${runTag}@cinecompare.test`, displayName: 'PG8B2 Reviewer', role: 'reviewer' },
          }),
        'SLOT_OWNERSHIP_CONFLICT',
        'reviewSubmission blocks cross-cinema slot overwrite',
        errors
      );

      const published = (
        await pool.query(
          `SELECT cinema_id, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise, source_type, provider_name
             FROM showtimes WHERE slot_key = $1 AND provider_name = 'cinema-partner' AND data_source = 'provider'`,
          [ownedSlot]
        )
      ).rows[0];
      const subBStatus = (
        await pool.query(`SELECT status FROM partner_submissions WHERE id = $1`, [subBId])
      ).rows[0].status;

      assert(
        published?.cinema_id === cinemaAId &&
          Number(published?.base_price_paise) === 32000 &&
          published?.convenience_fee_paise === null &&
          published?.tax_paise === null &&
          published?.final_payable_paise === null &&
          published?.source_type === 'partner' &&
          subBStatus === 'pending',
        `Cinema A showtime must stay intact and Cinema B submission stay pending: ${JSON.stringify({ published, subBStatus })}`,
        errors
      );
      results.push('PG Live Approval Guard — SLOT_OWNERSHIP_CONFLICT & SELF_APPROVAL_FORBIDDEN preserve Cinema A showtime and NULL pricing');
    }

    // ------------------------------------------------------------------
    // Test 5: Outer transaction ROLLBACK persists failed sync_runs + post-COMMIT safety
    // ------------------------------------------------------------------
    {
      const abortSlot1 = `pg8b2-abort1-${runTag}`;
      const abortSlot2 = `pg8b2-abort2-${runTag}`;
      const abortCtrl = new AbortController();
      const abortingAuditLog = {
        async recordEvent(evt) {
          const out = await auditLog.recordEvent(evt);
          if (evt.newState?.targetSlotKey === abortSlot1) {
            abortCtrl.abort(new Error('mid-batch abort'));
          }
          return out;
        },
      };

      const prevRunsCount = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM sync_runs WHERE provider_name = $1`, [TEST_PROVIDER])).rows[0].c
      );

      await assertRejectsCode(
        () =>
          stagePartnerSync({
            integrationId,
            integrationService,
            connectorRegistry: makeRegistry([
              makeShowtime(cinemaAKey, movieKey, abortSlot1),
              makeShowtime(cinemaAKey, movieKey, abortSlot2),
            ]),
            pool,
            auditLog: abortingAuditLog,
            actor: { id: adminId },
            env: testEnv,
            httpClientOptions,
            options: { signal: abortCtrl.signal },
          }),
        'SYNC_ABORTED',
        'Mid-batch abort throws SYNC_ABORTED & rolls back tx',
        errors
      );

      const leakedSubs = (
        await pool.query(
          `SELECT target_slot_key FROM partner_submissions WHERE target_slot_key = ANY($1::text[])`,
          [[abortSlot1, abortSlot2]]
        )
      ).rows;
      const latestRun = (
        await pool.query(
          `SELECT status, records_upserted FROM sync_runs WHERE provider_name = $1 ORDER BY started_at DESC LIMIT 1`,
          [TEST_PROVIDER]
        )
      ).rows[0];
      const newRunsCount = Number(
        (await pool.query(`SELECT COUNT(*) AS c FROM sync_runs WHERE provider_name = $1`, [TEST_PROVIDER])).rows[0].c
      );

      assert(leakedSubs.length === 0, `Outer ROLLBACK must leave 0 aborted submissions, found ${JSON.stringify(leakedSubs)}`, errors);
      assert(
        newRunsCount === prevRunsCount + 1 &&
          latestRun?.status === 'failed' &&
          Number(latestRun?.records_upserted) === 0,
        `Out-of-tx sync_runs row must persist as failed after ROLLBACK, got ${JSON.stringify(latestRun)}`,
        errors
      );

      // Post-COMMIT outcome failure must NOT falsely mark committed batch or sync_runs failed
      const committedSlot = `pg8b2-postcommit-${runTag}`;
      const flakyOutcomeSvc = {
        ...integrationService,
        recordIntegrationSyncOutcome: async () => {
          throw new Error(`simulated post-commit failure ${TEST_SECRET}`);
        },
      };
      const pcRes = await stagePartnerSync({
        integrationId,
        integrationService: flakyOutcomeSvc,
        connectorRegistry: makeRegistry([makeShowtime(cinemaAKey, movieKey, committedSlot)]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      const pcSubExists = (
        await pool.query(
          `SELECT status FROM partner_submissions WHERE target_slot_key = $1`,
          [committedSlot]
        )
      ).rows.length === 1;
      const pcRunStatus = (
        await pool.query(`SELECT status FROM sync_runs WHERE id = $1`, [pcRes.syncRunId])
      ).rows[0]?.status;

      assert(
        pcRes.committed === true &&
          pcRes.status === 'succeeded' &&
          pcSubExists &&
          pcRunStatus === 'succeeded' &&
          Boolean(pcRes.outcomeUpdateError) &&
          !String(pcRes.outcomeUpdateError).includes(TEST_SECRET),
        `Post-COMMIT failure must preserve committed submission & sync_runs=succeeded: ${JSON.stringify(pcRes)}`,
        errors
      );
      results.push('PG Live Rollback & Post-COMMIT — outer ROLLBACK keeps failed sync_runs; post-COMMIT outcome error preserves succeeded batch');
    }

    // ------------------------------------------------------------------
    // Test 6: Real PG audit constraint failure inside savepoint (AUDIT_LOG_ERROR)
    // ------------------------------------------------------------------
    {
      await assertRejectsCode(
        () =>
          stagePartnerSync({
            integrationId,
            integrationService,
            connectorRegistry: makeRegistry([]),
            pool,
            auditLog: null,
            actor: { id: adminId },
            env: testEnv,
            httpClientOptions,
          }),
        'MISSING_AUDIT_LOG',
        'Live staging requires auditLog',
        errors
      );

      const audOk1 = `pg8b2-aud-ok1-${runTag}`;
      const audFail = `pg8b2-aud-fail-${runTag}`;
      const audOk2 = `pg8b2-aud-ok2-${runTag}`;

      const partialAuditLog = {
        async recordEvent(evt) {
          if (evt.newState?.targetSlotKey === audFail) {
            // Trigger a real PostgreSQL CHECK constraint failure (23514) on admin_audit_logs.action
            await evt.client.query(
              `INSERT INTO admin_audit_logs (actor_email, actor_role, action)
               VALUES ('pg8b2@cinecompare.test', 'admin', 'invalid.audit_action')`
            );
          }
          return auditLog.recordEvent(evt);
        },
      };

      const audRes = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          makeShowtime(cinemaAKey, movieKey, audOk1),
          makeShowtime(cinemaAKey, movieKey, audFail),
          makeShowtime(cinemaAKey, movieKey, audOk2),
        ]),
        pool,
        auditLog: partialAuditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });

      const stagedAfterAudit = (
        await pool.query(
          `SELECT target_slot_key FROM partner_submissions
            WHERE cinema_id = $1 AND target_slot_key = ANY($2::text[])
            ORDER BY target_slot_key`,
          [cinemaAId, [audOk1, audFail, audOk2]]
        )
      ).rows.map((r) => r.target_slot_key);

      assert(
        audRes.status === 'partial' &&
          audRes.recordsStaged === 2 &&
          audRes.dbErrorCount === 1 &&
          audRes.sampleDbErrors?.[0]?.code === 'AUDIT_LOG_ERROR',
        `Expected partial with AUDIT_LOG_ERROR, got ${JSON.stringify(audRes)}`,
        errors
      );
      assert(
        stagedAfterAudit.length === 2 &&
          stagedAfterAudit.includes(audOk1) &&
          stagedAfterAudit.includes(audOk2) &&
          !stagedAfterAudit.includes(audFail),
        `Failed audit record must be rolled back by savepoint: ${JSON.stringify(stagedAfterAudit)}`,
        errors
      );
      results.push('PG Live Audit Failure — real 23514 on admin_audit_logs rolls back only that record and flags AUDIT_LOG_ERROR');
    }

    // ------------------------------------------------------------------
    // Test 7 (Phase 8B.3): cinema_partner_profiles provenance protection
    // ------------------------------------------------------------------
    {
      const partnerUserId = (
        await pool.query(
          `INSERT INTO admin_users (email, display_name, password_hash, role, is_active)
           VALUES ($1, 'PG8B3 Partner', $2, 'cinema_partner', TRUE)
           RETURNING id`,
          [`pg8b3-partner-${runTag}@cinecompare.test`, dummyHash]
        )
      ).rows[0].id;
      extraAdminUserIds.push(partnerUserId);
      await pool.query(
        `INSERT INTO cinema_partner_assignments (user_id, cinema_id, city_id, data_source, is_active, assigned_by_user_id)
         VALUES ($1, $2, $3, 'provider', TRUE, $4)`,
        [partnerUserId, cinemaAId, cityId, adminId]
      );
      const profSub = await partnerService.createSubmission({
        user: { id: partnerUserId, email: `pg8b3-partner-${runTag}@cinecompare.test`, displayName: 'PG8B3 Partner', role: 'cinema_partner' },
        cinemaId: cinemaAId,
        submissionType: 'cinema_profile',
        payload: {
          name: 'PG Cinema A Partner Name',
          area: 'Cyber Hub',
          address: 'Overlay Address',
          formats: ['2D', '3D'],
          screenCount: 5,
        },
      });
      await partnerService.reviewSubmission({
        submissionId: profSub.id,
        decision: 'approve',
        actor: { id: reviewerId, email: `pg8b2-reviewer-${runTag}@cinecompare.test`, displayName: 'PG8B2 Reviewer', role: 'reviewer' },
      });
      const rawCin = (
        await pool.query(`SELECT name, provider_name, source_type FROM cinemas WHERE id = $1`, [cinemaAId])
      ).rows[0];
      const overlayRow = (
        await pool.query(`SELECT name, source_type, provider_name FROM cinema_partner_profiles WHERE cinema_id = $1`, [cinemaAId])
      ).rows[0];
      const partnerListed = await partnerService.listAssignedCinemas({
        user: { id: partnerUserId, email: `pg8b3-partner-${runTag}@cinecompare.test`, displayName: 'PG8B3 Partner', role: 'cinema_partner' },
      });
      const repo = createCinemaDbRepository(pool, { dataSource: 'provider' });
      const repoCinemas = await repo.getCinemasByCity({ cityId: cityKey });

      assert(
        rawCin?.name === 'PG Cinema A' &&
          rawCin?.provider_name === TEST_PROVIDER &&
          rawCin?.source_type === 'external_provider' &&
          overlayRow?.name === 'PG Cinema A Partner Name' &&
          overlayRow?.source_type === 'partner' &&
          partnerListed[0]?.name === 'PG Cinema A Partner Name' &&
          partnerListed[0]?.providerName === TEST_PROVIDER,
        `cinema_partner_profiles overlay failed to protect cinemas provenance: ${JSON.stringify({ rawCin, overlayRow, partnerListed })}`,
        errors
      );
      const repoHit = repoCinemas.find((c) => c.id === cinemaAKey || c.name === 'PG Cinema A Partner Name');
      assert(
        Boolean(repoHit) && repoHit.name === 'PG Cinema A Partner Name',
        `Repository getCinemasByCity() did not expose cinema_partner_profiles overlay: ${JSON.stringify(repoCinemas)}`,
        errors
      );

      // Cross-cinema pending slot conflict & same-cinema duplicate pending via createSubmission()
      const portalSlot = `pg8b3-portal-${runTag}`;
      await partnerService.createSubmission({
        user: { id: partnerUserId, email: `pg8b3-partner-${runTag}@cinecompare.test`, displayName: 'PG8B3 Partner', role: 'cinema_partner' },
        cinemaId: cinemaAId,
        submissionType: 'showtime_upsert',
        targetSlotKey: portalSlot,
        payload: {
          movieId,
          showDate: '2026-12-31',
          displayTime: '06:00 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
          pricing: { basePricePaise: 25000 },
        },
      });
      await assertRejectsCode(
        () =>
          partnerService.createSubmission({
            user: { id: partnerUserId, email: `pg8b3-partner-${runTag}@cinecompare.test`, displayName: 'PG8B3 Partner', role: 'cinema_partner' },
            cinemaId: cinemaAId,
            submissionType: 'showtime_upsert',
            targetSlotKey: portalSlot,
            payload: {
              movieId,
              showDate: '2026-12-31',
              displayTime: '06:00 PM',
              language: 'Hindi',
              format: '2D',
              seatTier: 'Classic',
              pricing: { basePricePaise: 26000 },
            },
          }),
        'PENDING_SUBMISSION_EXISTS',
        'Duplicate same-cinema pending submission blocked in createSubmission()',
        errors
      );

      const partnerBUserId = (
        await pool.query(
          `INSERT INTO admin_users (email, display_name, password_hash, role, is_active)
           VALUES ($1, 'PG8B3 Partner B', $2, 'cinema_partner', TRUE)
           RETURNING id`,
          [`pg8b3-partner-b-${runTag}@cinecompare.test`, dummyHash]
        )
      ).rows[0].id;
      extraAdminUserIds.push(partnerBUserId);
      await pool.query(
        `INSERT INTO cinema_partner_assignments (user_id, cinema_id, city_id, data_source, is_active, assigned_by_user_id)
         VALUES ($1, $2, $3, 'provider', TRUE, $4)`,
        [partnerBUserId, cinemaBId, cityId, adminId]
      );
      await assertRejectsCode(
        () =>
          partnerService.createSubmission({
            user: { id: partnerBUserId, email: `pg8b3-partner-b-${runTag}@cinecompare.test`, displayName: 'PG8B3 Partner B', role: 'cinema_partner' },
            cinemaId: cinemaBId,
            submissionType: 'showtime_upsert',
            targetSlotKey: portalSlot,
            payload: {
              movieId,
              showDate: '2026-12-31',
              displayTime: '06:00 PM',
              language: 'Hindi',
              format: '2D',
              seatTier: 'Classic',
              pricing: { basePricePaise: 19000 },
            },
          }),
        'SLOT_OWNERSHIP_CONFLICT',
        'Cross-cinema pending slot conflict blocked in createSubmission()',
        errors
      );

      // Clean up temporary partner domain records in FK order.
      // Test admin_users referenced by append-only admin_audit_logs are intentionally
      // preserved (handled in finally) because ON DELETE SET NULL triggers an UPDATE
      // blocked by trg_admin_audit_logs_immutable.
      await pool.query(`DELETE FROM partner_submissions WHERE cinema_id IN ($1, $2) AND submitted_by_user_id = ANY($3::uuid[])`, [cinemaAId, cinemaBId, [partnerUserId, partnerBUserId]]);
      await pool.query(`DELETE FROM cinema_partner_profiles WHERE cinema_id IN ($1, $2)`, [cinemaAId, cinemaBId]);
      await pool.query(`DELETE FROM cinema_partner_assignments WHERE cinema_id IN ($1, $2)`, [cinemaAId, cinemaBId]);

      results.push('PG Live 8B.3 Provenance & Portal Locking — overlay protects cinemas provenance; createSubmission() enforces 409 conflicts');
    }

    // ------------------------------------------------------------------
    // Test 8 (Phase 8B.3): provider_external_ids resolution, integration lock & unchanged skip
    // ------------------------------------------------------------------
    {
      const extCinId = `PG8B3-CIN-${runTag}`;
      const extMovId = `PG8B3-MOV-${runTag}`;
      const inactiveExtCinId = `PG8B3-INACTIVE-${runTag}`;
      const demoExtCinId = `PG8B3-DEMO-${runTag}`;
      demoOnlyCityId = (
        await pool.query(
          `INSERT INTO cities (city_key, name, state, lat, lng, data_source, is_demo, provider_name)
           VALUES ($1, 'PG Demo City', 'Haryana', 28.45, 77.02, 'demo', TRUE, 'demo-seed')
           RETURNING id`,
          [`pg8b3-demo-city-${runTag}`]
        )
      ).rows[0].id;
      demoOnlyCinemaId = (
        await pool.query(
          `INSERT INTO cinemas (
             cinema_key, city_id, name, area, lat, lng,
             data_source, source_type, is_demo, provider_name
           )
           VALUES ($1, $2, 'PG Demo Cinema', 'MG Road', 28.45, 77.02, 'demo', 'demo', TRUE, 'demo-seed')
           RETURNING id`,
          [`pg8b3-demo-cin-${runTag}`, demoOnlyCityId]
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO provider_external_ids (
           provider_name, data_source, entity_type, internal_id, external_id, match_method, is_active
         )
         VALUES
           ($1, 'provider', 'cinema', $2, $3, 'exact', TRUE),
           ($1, 'provider', 'movie', $4, $5, 'exact', TRUE),
           ($1, 'provider', 'cinema', $6, $7, 'exact', FALSE),
           ($1, 'provider', 'cinema', $8, $9, 'exact', TRUE)`,
        [TEST_PROVIDER, cinemaAId, extCinId, movieId, extMovId, cinemaBId, inactiveExtCinId, demoOnlyCinemaId, demoExtCinId]
      );

      const extSlot = `pg8b3-ext-${runTag}`;
      const extRes = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          {
            externalCinemaId: extCinId,
            externalMovieId: extMovId,
            slotKey: extSlot,
            showDate: '2026-12-31',
            displayTime: '08:15 PM',
            language: 'Hindi',
            format: '3D',
            seatTier: 'Prime',
            pricing: { basePricePaise: 34000 },
          },
          {
            externalCinemaId: `UNMAPPED-${runTag}`,
            cinemaKey: cinemaAKey, // must NOT fall back when externalCinemaId is explicit
            externalMovieId: extMovId,
            slotKey: `pg8b3-ext-unmapped-${runTag}`,
            showDate: '2026-12-31',
            displayTime: '09:15 PM',
            language: 'Hindi',
            format: '2D',
            seatTier: 'Classic',
            pricing: { basePricePaise: 21000 },
          },
          {
            externalCinemaId: inactiveExtCinId, // inactive mapping must fail closed
            externalMovieId: extMovId,
            slotKey: `pg8b3-ext-inactive-${runTag}`,
            showDate: '2026-12-31',
            displayTime: '09:30 PM',
            language: 'Hindi',
            format: '2D',
            seatTier: 'Classic',
            pricing: { basePricePaise: 21000 },
          },
          {
            externalCinemaId: demoExtCinId, // demo UUID must NEVER resolve in provider scope
            externalMovieId: extMovId,
            slotKey: `pg8b3-ext-demo-${runTag}`,
            showDate: '2026-12-31',
            displayTime: '09:45 PM',
            language: 'Hindi',
            format: '2D',
            seatTier: 'Classic',
            pricing: { basePricePaise: 21000 },
          },
        ]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      assert(
        extRes.status === 'partial' &&
          extRes.recordsStaged === 1 &&
          extRes.unresolvedCount === 2 &&
          extRes.invalidCount === 1 &&
          extRes.sampleInvalid?.[0]?.code === 'INACTIVE_EXTERNAL_ID',
        `Live PG provider_external_ids resolution failed (expected 1 staged, 2 unresolved, 1 INACTIVE_EXTERNAL_ID): ${JSON.stringify(extRes)}`,
        errors
      );

      // Approve extSlot so we can test unchanged approved showtime detection
      const extSubId = (
        await pool.query(
          `SELECT id FROM partner_submissions WHERE cinema_id = $1 AND target_slot_key = $2 AND status = 'pending'`,
          [cinemaAId, extSlot]
        )
      ).rows[0].id;
      await partnerService.reviewSubmission({
        submissionId: extSubId,
        decision: 'approve',
        actor: { id: reviewerId, email: `pg8b2-reviewer-${runTag}@cinecompare.test`, displayName: 'PG8B2 Reviewer', role: 'reviewer' },
      });

      const unchangedRes = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          {
            externalCinemaId: extCinId,
            externalMovieId: extMovId,
            slotKey: extSlot,
            showDate: '2026-12-31',
            displayTime: '08:15 PM',
            language: 'Hindi',
            format: '3D',
            seatTier: 'Prime',
            pricing: { basePricePaise: 34000 },
          },
        ]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      const changedPriceRes = await stagePartnerSync({
        integrationId,
        integrationService,
        connectorRegistry: makeRegistry([
          {
            externalCinemaId: extCinId,
            externalMovieId: extMovId,
            slotKey: extSlot,
            showDate: '2026-12-31',
            displayTime: '08:15 PM',
            language: 'Hindi',
            format: '3D',
            seatTier: 'Prime',
            // null -> 0 fee change MUST be detected as changed (not unchanged!)
            pricing: { basePricePaise: 34000, convenienceFeePaise: 0, taxPaise: 0 },
          },
        ]),
        pool,
        auditLog,
        actor: { id: adminId },
        env: testEnv,
        httpClientOptions,
      });
      const extRunMeta = (
        await pool.query(`SELECT lock_owner, lease_expires_at, status FROM sync_runs WHERE id = $1`, [unchangedRes.syncRunId])
      ).rows[0];
      assert(
        unchangedRes.status === 'succeeded' &&
          unchangedRes.unchangedSkipped === 1 &&
          unchangedRes.recordsStaged === 0 &&
          changedPriceRes.status === 'succeeded' &&
          changedPriceRes.unchangedSkipped === 0 &&
          changedPriceRes.recordsStaged === 1 &&
          typeof extRunMeta?.lock_owner === 'string' &&
          extRunMeta.lock_owner.startsWith('staging-') &&
          extRunMeta.lease_expires_at === null,
        `Unchanged/null-vs-0/lock_owner check failed: ${JSON.stringify({ unchangedRes, changedPriceRes, extRunMeta })}`,
        errors
      );

      // Integration-level advisory lock returns skipped_locked while another dedicated client holds it
      const intLockKey = `cinecompare_partner_sync:${integrationId}`;
      const lockHolder = await pool.connect();
      try {
        await lockHolder.query(`SELECT pg_advisory_lock(hashtext($1))`, [intLockKey]);
        const lockedRes = await stagePartnerSync({
          integrationId,
          integrationService,
          connectorRegistry: makeRegistry([makeShowtime(cinemaAKey, movieKey, `pg8b3-locked-${runTag}`)]),
          pool,
          auditLog,
          actor: { id: adminId },
          env: testEnv,
          httpClientOptions,
        });
        assert(
          lockedRes.status === 'skipped_locked' &&
            lockedRes.code === 'SYNC_ALREADY_RUNNING' &&
            lockedRes.recordsStaged === 0,
          `Expected skipped_locked while lock held, got ${JSON.stringify(lockedRes)}`,
          errors
        );
      } finally {
        await lockHolder.query(`SELECT pg_advisory_unlock(hashtext($1))`, [intLockKey]).catch(() => {});
        lockHolder.release();
      }

      results.push('PG Live 8B.3 External IDs, Lock & Diff Skip — provider_external_ids, skipped_locked & unchangedSkipped verified');
    }
  } finally {
    // Clean up temporary trigger and isolated test rows (admin_audit_logs is append-only)
    if (triggerCreated) {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON partner_submissions`).catch(() => {});
      await pool.query(`DROP FUNCTION IF EXISTS ${triggerFnName}()`).catch(() => {});
    }
    if (cinemaAId || cinemaBId) {
      const ids = [cinemaAId, cinemaBId].filter(Boolean);
      await pool.query(`DELETE FROM cinema_partner_profiles WHERE cinema_id = ANY($1::uuid[])`, [ids]).catch(() => {});
      await pool.query(`DELETE FROM cinema_partner_assignments WHERE cinema_id = ANY($1::uuid[])`, [ids]).catch(() => {});
      await pool.query(`DELETE FROM partner_submissions WHERE cinema_id = ANY($1::uuid[])`, [ids]).catch(() => {});
      await pool.query(`DELETE FROM showtimes WHERE cinema_id = ANY($1::uuid[])`, [ids]).catch(() => {});
    }
    await pool.query(`DELETE FROM provider_external_ids WHERE provider_name = $1`, [TEST_PROVIDER]).catch(() => {});
    if (movieId && cityId) {
      await pool.query(`DELETE FROM movie_city_availability WHERE movie_id = $1 AND city_id = $2`, [movieId, cityId]).catch(() => {});
    }
    if (integrationId) {
      await pool.query(`DELETE FROM partner_integrations WHERE id = $1`, [integrationId]).catch(() => {});
    }
    await pool.query(`DELETE FROM sync_runs WHERE provider_name = $1`, [TEST_PROVIDER]).catch(() => {});
    await pool.query(`DELETE FROM provider_registry WHERE provider_name = $1`, [TEST_PROVIDER]).catch(() => {});
    if (cinemaAId || cinemaBId) {
      const ids = [cinemaAId, cinemaBId].filter(Boolean);
      await pool.query(`DELETE FROM cinemas WHERE id = ANY($1::uuid[])`, [ids]).catch(() => {});
    }
    if (demoOnlyCinemaId) {
      await pool.query(`DELETE FROM cinemas WHERE id = $1`, [demoOnlyCinemaId]).catch(() => {});
    }
    if (movieId) await pool.query(`DELETE FROM movies WHERE id = $1`, [movieId]).catch(() => {});
    if (cityId) await pool.query(`DELETE FROM cities WHERE id = $1`, [cityId]).catch(() => {});
    if (demoOnlyCityId) {
      await pool.query(`DELETE FROM cities WHERE id = $1`, [demoOnlyCityId]).catch(() => {});
    }
    if (adminId || reviewerId || extraAdminUserIds.length > 0) {
      // Preserve test admin_users referenced by append-only admin_audit_logs rows:
      // admin_audit_logs.actor_user_id uses ON DELETE SET NULL, which triggers an UPDATE
      // intentionally blocked by trg_admin_audit_logs_immutable. CI runs against an
      // ephemeral PostgreSQL database, so leaving referenced test users preserves immutability.
      const uIds = [adminId, reviewerId, ...extraAdminUserIds].filter(Boolean);
      await pool
        .query(
          `DELETE FROM admin_users u
            WHERE u.id = ANY($1::uuid[])
              AND NOT EXISTS (
                SELECT 1 FROM admin_audit_logs a WHERE a.actor_user_id = u.id
              )`,
          [uIds]
        )
        .catch(() => {});
    }
    await pool.end();
  }

  console.log('--- CINECOMPARE PHASE 8B.3 LIVE POSTGRESQL 16 STAGING TEST REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

runLivePgTests().catch((err) => {
  console.error('FAIL  partner-sync-staging-pg-check:', err);
  process.exit(1);
});
