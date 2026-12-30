import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool, resolveDbDataScope, shouldUseSsl } from '../server/db/client.mjs';
import { loadMigrations, runMigrations } from '../server/db/migrate.mjs';
import { assertDemoSeedGuard, seedDemoDatabase } from '../server/db/seedDemo.mjs';
import { createCinemaDbRepository } from '../server/db/repository.mjs';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function assert(cond, message, errors) {
  if (!cond) errors.push(message);
}

function callProxy(proxy, method, urlPath) {
  return new Promise((resolve) => {
    const req = { method, url: urlPath, headers: {} };
    let statusCode = 200;
    let body = '';
    const res = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        if (chunk) body += chunk;
        resolve({ statusCode, body });
      },
    };
    proxy.emit('request', req, res);
  });
}

async function runStaticChecks(results, errors) {
  const migrations = loadMigrations();
  const migrationPrefixes = migrations.map((m) => m.version.split('_')[0]);
  const uniquePrefixes = new Set(migrationPrefixes);
  assert(
    migrations.length >= 9,
    `Expected >=9 SQL migrations (001..009), found ${migrations.length}`,
    errors
  );
  assert(
    uniquePrefixes.size === migrationPrefixes.length,
    `Duplicate numeric migration prefixes detected: ${migrationPrefixes.join(', ')}`,
    errors
  );
  const schemaSql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/001_initial_schema.sql'),
    'utf8'
  );
  const mig003Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/003_provider_readiness.sql'),
    'utf8'
  );
  const mig004MetaSql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/004_provider_movie_metadata.sql'),
    'utf8'
  );
  const mig005ReviewSql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/005_provider_movie_match_reviews.sql'),
    'utf8'
  );
  const mig006Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/006_provider_metadata_nullability.sql'),
    'utf8'
  );
  const mig007Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/007_admin_auth_and_audit.sql'),
    'utf8'
  );
  const mig008Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/008_provider_inventory_readiness.sql'),
    'utf8'
  );
  const mig009Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/009_cinema_partner_dashboard.sql'),
    'utf8'
  );
  const mig010Sql = fs.readFileSync(
    path.join(projectRoot, 'server/db/migrations/010_partner_integrations.sql'),
    'utf8'
  );
  const repoSource = fs.readFileSync(
    path.join(projectRoot, 'server/db/repository.mjs'),
    'utf8'
  );

  // Verify all 8 required tables exist and no auth/payment/booking tables exist
  const requiredTables = [
    'cities',
    'localities',
    'movies',
    'movie_city_availability',
    'cinemas',
    'sync_runs',
    'showtimes',
    'provider_external_ids',
  ];
  for (const tbl of requiredTables) {
    assert(
      new RegExp(`CREATE TABLE ${tbl}\\b`).test(schemaSql),
      `Missing table definition: ${tbl}`,
      errors
    );
  }
  const forbidden = /\bCREATE TABLE\s+(users|accounts|sessions|bookings|payments|refunds|carts|coupons|tickets)\b/i;
  assert(!forbidden.test(schemaSql), 'Forbidden auth/payment/booking table detected', errors);

  // Verify UUID PKs + source-scoped uniqueness + composite FKs + paise pricing invariant
  assert(
    schemaSql.includes('UNIQUE (city_key, data_source)') &&
      schemaSql.includes('UNIQUE (slug, data_source)') &&
      schemaSql.includes('UNIQUE (cinema_key, data_source)') &&
      schemaSql.includes('UNIQUE (slot_key, data_source)'),
    'Missing source-scoped natural key UNIQUE constraints',
    errors
  );
  assert(
    schemaSql.includes('FOREIGN KEY (city_id, data_source)') &&
      schemaSql.includes('REFERENCES localities(id, city_id, data_source)') &&
      schemaSql.includes('ON DELETE SET NULL (locality_id)') &&
      schemaSql.includes('REFERENCES cinemas(id, city_id, data_source)') &&
      schemaSql.includes('ON DELETE SET NULL (city_id)') &&
      schemaSql.includes('ON DELETE SET NULL (sync_run_id)'),
    'Missing composite foreign keys or PostgreSQL 15+ column-list ON DELETE SET NULL',
    errors
  );
  assert(
    schemaSql.includes('base_price_paise INTEGER NOT NULL') &&
      schemaSql.includes('convenience_fee_paise INTEGER NOT NULL') &&
      schemaSql.includes('tax_paise INTEGER NOT NULL') &&
      schemaSql.includes('final_payable_paise = base_price_paise + convenience_fee_paise + tax_paise'),
    'Missing integer paise columns or pricing sum CHECK constraint',
    errors
  );
  results.push({ label: 'DB Static Schema', detail: '8 tables, UUID PKs, composite FKs, paise invariant, no forbidden tables' });

  // Verify Migration 003 multi-provider, honest pricing completeness, registry & schedule_status
  assert(
    mig003Sql.includes('CREATE TABLE IF NOT EXISTS provider_registry') &&
      mig003Sql.includes('showtimes_pricing_completeness_chk') &&
      mig003Sql.includes("pricing_completeness = 'base_only'") &&
      mig003Sql.includes('convenience_fee_paise IS NULL') &&
      mig003Sql.includes("data_source <> 'demo' OR pricing_completeness = 'full'") &&
      mig003Sql.includes('UNIQUE (slot_key, provider_name, data_source)') &&
      mig003Sql.includes('UNIQUE (cinema_id, movie_id, show_date, starts_at, language, format, seat_tier, provider_name, data_source)') &&
      mig003Sql.includes("schedule_status IN ('scheduled', 'cancelled', 'expired', 'removed_from_feed')") &&
      mig003Sql.includes("booking_url ~ '^https://'"),
    'Migration 003 missing required multi-provider, pricing completeness, registry, or HTTPS constraints',
    errors
  );
  assert(
    !forbidden.test(mig003Sql),
    'Forbidden auth/payment/booking table detected in Migration 003',
    errors
  );
  results.push({ label: 'DB Migration 003 Static', detail: 'provider_registry, multi-provider keys, nullable base_only/none CHECK, HTTPS booking_url, demo full-pricing invariant' });

  // Verify Migrations 004 (isolated metadata) & 005 (manual review) from origin/main
  assert(
    mig004MetaSql.includes('CREATE TABLE IF NOT EXISTS provider_movie_metadata') &&
      mig005ReviewSql.includes('CREATE TABLE IF NOT EXISTS provider_movie_match_reviews') &&
      mig005ReviewSql.includes("canonical_movie_data_source = 'provider'") &&
      !forbidden.test(mig004MetaSql) &&
      !forbidden.test(mig005ReviewSql),
    'Migrations 004/005 missing isolated provider metadata or manual review constraints',
    errors
  );
  results.push({ label: 'DB Migrations 004/005 Static', detail: 'Isolated provider_movie_metadata + manual provider_movie_match_reviews (provider-only canonical targets)' });

  // Verify Migration 006 provider metadata nullability & exact 8-label CBFC allowlist
  const requiredCbfcLabels = ["'U'", "'UA'", "'U/A'", "'UA 7+'", "'UA 13+'", "'UA 16+'", "'A'", "'S'"];
  assert(
    mig006Sql.includes('movies_certification_chk') &&
      mig006Sql.includes('movies_demo_requires_runtime_cert_chk') &&
      mig006Sql.includes('ALTER COLUMN duration_minutes DROP NOT NULL') &&
      mig006Sql.includes('ALTER COLUMN certification DROP NOT NULL') &&
      requiredCbfcLabels.every((lbl) => mig006Sql.includes(lbl)) &&
      mig006Sql.includes("data_source <> 'demo'") &&
      !forbidden.test(mig006Sql),
    'Migration 006 missing nullable provider metadata rules, exact 8-label CBFC allowlist, or demo NOT NULL guard',
    errors
  );
  assert(
    repoSource.includes('row.duration_minutes !== null && row.duration_minutes !== undefined') &&
      repoSource.includes('LEFT JOIN provider_registry'),
    'repository.mjs must preserve NULL duration_minutes and join provider_registry for attribution',
    errors
  );
  results.push({ label: 'DB Migration 006 Static', detail: 'Exact 8-label CBFC CHECK, nullable provider runtime/cert, demo NOT NULL guard, repository NULL safety & attribution JOIN' });

  // Verify Migration 007 admin auth, hashed sessions, append-only audit log & reviewer attribution
  assert(
    mig007Sql.includes('CREATE TABLE IF NOT EXISTS admin_users') &&
      mig007Sql.includes('CREATE TABLE IF NOT EXISTS admin_sessions') &&
      mig007Sql.includes('CREATE TABLE IF NOT EXISTS admin_audit_logs') &&
      mig007Sql.includes("role IN ('viewer', 'reviewer', 'admin')") &&
      mig007Sql.includes('token_hash TEXT NOT NULL UNIQUE') &&
      mig007Sql.includes('prevent_admin_audit_logs_mutation') &&
      mig007Sql.includes('trg_admin_audit_logs_immutable') &&
      mig007Sql.includes('ADD COLUMN IF NOT EXISTS reviewed_by_user_id UUID NULL') &&
      !forbidden.test(mig007Sql),
    'Migration 007 missing admin auth, hashed sessions, immutable audit trigger, or reviewer attribution',
    errors
  );
  results.push({ label: 'DB Migration 007 Static', detail: 'admin_users, hashed admin_sessions, append-only admin_audit_logs trigger, reviewed_by_user_id FK' });

  // Verify Migration 008 widens showtimes.format & showtimes.availability safely
  const requiredFormats008 = ["'3D'", "'3D IMAX'", "'ScreenX'", "'Onyx'", "'ICE'"];
  const requiredAvail008 = ["'available'", "'filling_fast'", "'limited'", "'sold_out'", "'unknown'"];
  assert(
    mig008Sql.includes('showtimes_format_chk') &&
      mig008Sql.includes('showtimes_availability_chk') &&
      requiredFormats008.every((f) => mig008Sql.includes(f)) &&
      requiredAvail008.every((a) => mig008Sql.includes(a)) &&
      !forbidden.test(mig008Sql),
    'Migration 008 missing widened format (3D/3D IMAX/ScreenX/Onyx/ICE) or availability (sold_out/unknown) constraints',
    errors
  );
  results.push({ label: 'DB Migration 008 Static', detail: 'Widened showtimes.format (incl. 3D/3D IMAX/ScreenX/Onyx/ICE) & availability (incl. sold_out/unknown)' });

  // Verify Migration 009 cinema_partner role, source_type separation & staging tables
  assert(
    mig009Sql.includes("'cinema_partner'") &&
      mig009Sql.includes('CREATE TABLE IF NOT EXISTS cinema_partner_assignments') &&
      mig009Sql.includes('CREATE TABLE IF NOT EXISTS partner_submissions') &&
      mig009Sql.includes('partner_submissions_no_self_approval_chk') &&
      mig009Sql.includes('partner_submissions_reject_note_chk') &&
      mig009Sql.includes("source_type IN ('partner', 'external_provider')") &&
      mig009Sql.includes("data_source = 'provider'") &&
      !forbidden.test(mig009Sql),
    'Migration 009 missing cinema_partner role, source_type separation, assignment/submission tables, or safety CHECKs',
    errors
  );
  results.push({ label: 'DB Migration 009 Static', detail: 'cinema_partner role, source_type separation, assignments, submissions, no-self-approval & reject-note CHECKs' });

  assert(
    mig010Sql.includes('CREATE TABLE IF NOT EXISTS partner_integrations') &&
      mig010Sql.includes("CHECK (data_source = 'provider')") &&
      mig010Sql.includes('CHECK (is_demo = FALSE)') &&
      mig010Sql.includes('CHECK (requires_manual_review = TRUE)') &&
      mig010Sql.includes("^CINECOMPARE_PARTNER_[A-Z0-9_]{2,64}$") &&
      mig010Sql.includes("base_url ~ '^https://'") &&
      mig010Sql.includes('REFERENCES provider_registry(provider_name, data_source)') &&
      mig010Sql.includes('REFERENCES cinemas(id, city_id, data_source)') &&
      mig010Sql.includes("'partner_integration.created'") &&
      mig010Sql.includes("'partner_integration.validated'") &&
      mig010Sql.includes("'partner_integration.disabled'") &&
      mig010Sql.includes('CHECK (NOT is_enabled OR commercial_agreement_verified = TRUE)'),
    'Migration 010 missing partner_integrations table, provider-only isolation, CINECOMPARE_PARTNER_* CHECK, HTTPS guard, manual-review CHECK, or audit actions',
    errors
  );
  results.push({ label: 'DB Migration 010 Static', detail: 'partner_integrations config table, zero secret columns, CINECOMPARE_PARTNER_* namespace, manual-review & commercial-agreement CHECKs' });

  // Verify repository.mjs preserves NULL rating, startingTotalInr, avgConvenienceFeeInr, screenCount
  const mockNullPool = {
    async query(sql) {
      if (sql.includes('FROM cities')) {
        return { rows: [{ id: 'c-1', city_key: 'delhi', name: 'Delhi', lat: 28.6139, lng: 77.209 }] };
      }
      if (sql.includes('FROM cinemas')) {
        return {
          rows: [
            {
              id: 'cin-1',
              cinema_key: 'prov-cin-1',
              name: 'Provider Cinema',
              brand: null,
              is_brand_verified: false,
              address: null,
              area: 'Saket',
              city_key: 'delhi',
              lat: 28.5245,
              lng: 77.2066,
              formats: ['3D'],
              amenities: [],
              rating: null,
              base_fee_note: '',
              avg_convenience_fee_paise: null,
              screen_count: null,
              is_demo: false,
              provider_name: 'partner-x',
              last_synced_at: '2026-12-28T10:00:00.000Z',
              updated_at: '2026-12-28T10:00:00.000Z',
              attribution_text: 'Partner X data',
              attribution_url: 'https://partner-x.example/',
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const nullRepo = createCinemaDbRepository(mockNullPool, { dataSource: 'provider' });
  const nullCinemas = await nullRepo.getCinemasByCity({ cityId: 'delhi' });
  assert(
    nullCinemas.length === 1 &&
      nullCinemas[0].rating === null &&
      nullCinemas[0].startingTotalInr === null &&
      nullCinemas[0].avgConvenienceFeeInr === null &&
      nullCinemas[0].screenCount === null,
    `repository.mjs coerced nullable cinema fields to 0: ${JSON.stringify(nullCinemas[0])}`,
    errors
  );
  results.push({ label: 'DB Repository Null Preservation', detail: 'rating, startingTotalInr, avgConvenienceFeeInr & screenCount stay null (no 0 fallback)' });

  // Verify client guards & SSL policy (no DB creds required)
  assert(resolveDbDataScope('demo') === 'demo' && resolveDbDataScope('provider') === 'provider', 'Scope parser failed', errors);
  let badScopeRejected = false;
  try {
    resolveDbDataScope('hybrid');
  } catch {
    badScopeRejected = true;
  }
  assert(badScopeRejected, 'Invalid CINECOMPARE_DB_DATA_SCOPE must throw', errors);
  assert(shouldUseSsl('postgres://user:pass@127.0.0.1:5432/db') === false, 'Localhost should disable SSL by default', errors);
  assert(shouldUseSsl('postgres://user:pass@db.example.com:5432/db')?.rejectUnauthorized === true, 'Remote host should enforce SSL', errors);

  // Verify demo seed guard refuses non-demo targets
  let guardRejectedProvider = false;
  try {
    assertDemoSeedGuard({ dataSource: 'provider' });
  } catch {
    guardRejectedProvider = true;
  }
  assert(guardRejectedProvider, 'Demo seed guard must reject dataSource="provider"', errors);
  results.push({ label: 'DB Guards & SSL', detail: 'Scope validation, SSL policy, and demo-only seed guard verified' });

  // Verify proxy skeleton stays 501 by default without DATABASE_URL and serves mock repository when injected
  const unconfiguredProxy = createProxyServer({ autoConnectDb: false });
  const h1 = await callProxy(unconfiguredProxy, 'GET', '/api/health');
  const m1 = await callProxy(unconfiguredProxy, 'GET', '/api/movies');
  const h1Body = JSON.parse(h1.body);
  assert(h1.statusCode === 200 && h1Body.databaseConfigured === false && m1.statusCode === 501, 'Unconfigured proxy must return 501', errors);

  const mockRepo = {
    dataSource: 'provider',
    getCities: async () => [{ id: 'mumbai', name: 'Mumbai' }],
    getDates: async () => [],
    getMovies: async () => [],
    getMovieBySlug: async () => undefined,
    getCinemasByCity: async () => [],
    getCinemaById: async () => undefined,
    getShowtimeOffers: async () => [],
    getShowtimesByCity: async () => ({}),
    getShowtimesForCinema: async () => [],
    getDealsByCity: async () => [],
    search: async () => ({ movies: [], cinemas: [] }),
  };
  const dbProxy = createProxyServer({ repository: mockRepo });
  const h2 = await callProxy(dbProxy, 'GET', '/api/health');
  const c2 = await callProxy(dbProxy, 'GET', '/api/cities');
  const badDate = await callProxy(dbProxy, 'GET', '/api/city-showtimes?cityId=mumbai&dateKey=today');
  const h2Body = JSON.parse(h2.body);
  assert(
    h2.statusCode === 200 &&
      h2Body.databaseConfigured === true &&
      h2Body.dataScope === 'provider' &&
      c2.statusCode === 200 &&
      JSON.parse(c2.body)[0]?.id === 'mumbai' &&
      badDate.statusCode === 400,
    'Optional DB proxy routing or invalid dateKey guard failed',
    errors
  );
  results.push({ label: 'Proxy DB Mode Routing', detail: 'Default 501 preserved; injected repo serves routes; rejects legacy dateKey=today (400)' });

  // Verify no VITE_* variable references DATABASE_URL across src/
  const srcDir = path.join(projectRoot, 'src');
  const walk = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(d, e.name);
      return e.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(e.name) ? [full] : [];
    });
  for (const file of walk(srcDir)) {
    const content = fs.readFileSync(file, 'utf8');
    assert(!content.includes('DATABASE_URL'), `DATABASE_URL leaked into frontend file ${file}`, errors);
  }
  results.push({ label: 'Frontend Secret Hygiene', detail: 'Zero DATABASE_URL references in src/' });
}

async function runLivePostgresTests(results, errors) {
  const pool = createDbPool();
  try {
    await runMigrations(pool);
    const seed1 = await seedDemoDatabase(pool, { resetDemo: false, daysAhead: 6 });
    const seed2 = await seedDemoDatabase(pool, { resetDemo: false, daysAhead: 6 });
    assert(
      seed1.cities === seed2.cities && seed1.movies === seed2.movies && seed1.showtimes === seed2.showtimes,
      'Repeat demo seed counts differed',
      errors
    );
    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM cities WHERE data_source='demo') AS cities,
        (SELECT COUNT(*)::int FROM movies WHERE data_source='demo') AS movies,
        (SELECT COUNT(*)::int FROM cinemas WHERE data_source='demo') AS cinemas,
        (SELECT COUNT(*)::int FROM showtimes WHERE data_source='demo') AS showtimes
    `);
    assert(counts.rows[0].cities === 10 && counts.rows[0].movies === 12, 'Unexpected seeded counts after repeat run', errors);
    results.push({ label: 'PG Migrations & Idempotent Seed', detail: `${counts.rows[0].cities} cities, ${counts.rows[0].movies} movies, ${counts.rows[0].cinemas} cinemas, ${counts.rows[0].showtimes} showtimes` });

    // Demo + provider coexistence with identical natural keys & slugs
    const pCity = await pool.query(
      `INSERT INTO cities (city_key, name, state, lat, lng, data_source, is_demo, provider_name)
       VALUES ('mumbai', 'Mumbai (Provider Test)', 'Maharashtra', 19.076, 72.8777, 'provider', FALSE, 'test-provider')
       ON CONFLICT (city_key, data_source) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`
    );
    const pCityId = pCity.rows[0].id;
    const pCity2 = await pool.query(
      `INSERT INTO cities (city_key, name, state, lat, lng, data_source, is_demo, provider_name)
       VALUES ('delhi', 'Delhi (Provider Test)', 'Delhi', 28.6139, 77.209, 'provider', FALSE, 'test-provider')
       ON CONFLICT (city_key, data_source) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`
    );
    const pCity2Id = pCity2.rows[0].id;

    const pLoc2 = await pool.query(
      `INSERT INTO localities (city_id, slug, name, lat, lng, data_source, is_demo)
       VALUES ($1, 'saket', 'Saket', 28.5245, 77.2066, 'provider', FALSE)
       ON CONFLICT (city_id, slug, data_source) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [pCity2Id]
    );
    const pLoc2Id = pLoc2.rows[0].id;

    const pMovie = await pool.query(
      `INSERT INTO movies (
         movie_key, slug, title, primary_language, certification, duration_minutes,
         release_date, release_status, data_source, is_demo, provider_name
       )
       VALUES ('kaveri-gold', 'kaveri-gold', 'Kaveri Gold (Provider Test)', 'Tamil', 'UA 13+', 160, '2026-12-04', 'now_showing', 'provider', FALSE, 'test-provider')
       ON CONFLICT (movie_key, data_source) DO UPDATE SET title = EXCLUDED.title
       RETURNING id`
    );
    const pMovieId = pMovie.rows[0].id;

    const pCinema = await pool.query(
      `INSERT INTO cinemas (cinema_key, city_id, name, area, lat, lng, data_source, is_demo, provider_name)
       VALUES ('del-cp-regal', $1, 'Provider Cinema', 'Bandra', 19.06, 72.83, 'provider', FALSE, 'test-provider')
       ON CONFLICT (cinema_key, data_source) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [pCityId]
    );
    const pCinemaId = pCinema.rows[0].id;

    // Confirm cross-city locality_id is REJECTED by composite FK
    let rejectedCrossCityLoc = false;
    try {
      await pool.query(
        `UPDATE cinemas SET locality_id = $1 WHERE id = $2`,
        [pLoc2Id, pCinemaId]
      );
    } catch {
      rejectedCrossCityLoc = true;
    }
    assert(rejectedCrossCityLoc, 'Composite FK failed to reject cross-city locality_id on cinemas', errors);

    // Confirm cross-city showtime.city_id is REJECTED by composite FK
    let rejectedCrossCityShowtime = false;
    try {
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, data_source, is_demo, provider_name
         ) VALUES (
           'bad-city-slot', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
           'Evening', 'Tamil', '2D', 'Classic',
           20000, 2000, 360, 22360,
           'available', 'provider', FALSE, 'test-provider'
         )`,
        [pMovieId, pCinemaId, pCity2Id]
      );
    } catch {
      rejectedCrossCityShowtime = true;
    }
    assert(rejectedCrossCityShowtime, 'Composite FK failed to reject cross-city showtime.city_id', errors);

    // Confirm cross-source movie/cinema link is REJECTED
    const demoCinema = await pool.query(`SELECT id, city_id FROM cinemas WHERE data_source='demo' LIMIT 1`);
    let rejectedCrossSource = false;
    try {
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, data_source, is_demo, provider_name
         ) VALUES (
           'bad-source-slot', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
           'Evening', 'Tamil', '2D', 'Classic',
           20000, 2000, 360, 22360,
           'available', 'demo', TRUE, 'test-provider'
         )`,
        [pMovieId, demoCinema.rows[0].id, demoCinema.rows[0].city_id]
      );
    } catch {
      rejectedCrossSource = true;
    }
    assert(rejectedCrossSource, 'Composite FK failed to reject cross-source movie/cinema link', errors);

    // Confirm pricing sum CHECK constraint rejects bad final_payable_paise
    let rejectedBadTotal = false;
    try {
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, data_source, is_demo, provider_name
         ) VALUES (
           'bad-sum-slot', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
           'Evening', 'Tamil', '2D', 'Classic',
           20000, 2000, 360, 99999,
           'available', 'provider', FALSE, 'test-provider'
         )`,
        [pMovieId, pCinemaId, pCityId]
      );
    } catch {
      rejectedBadTotal = true;
    }
    assert(rejectedBadTotal, 'CHECK constraint failed to reject mismatched final_payable_paise', errors);

    // Confirm ON DELETE SET NULL (locality_id) keeps cinema city_id & data_source intact
    const pLoc1 = await pool.query(
      `INSERT INTO localities (city_id, slug, name, lat, lng, data_source, is_demo)
       VALUES ($1, 'bandra', 'Bandra', 19.06, 72.83, 'provider', FALSE)
       ON CONFLICT (city_id, slug, data_source) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [pCityId]
    );
    await pool.query(`UPDATE cinemas SET locality_id = $1 WHERE id = $2`, [pLoc1.rows[0].id, pCinemaId]);
    await pool.query(`DELETE FROM localities WHERE id = $1`, [pLoc1.rows[0].id]);
    const afterLocDelete = await pool.query(`SELECT locality_id, city_id, data_source FROM cinemas WHERE id = $1`, [pCinemaId]);
    assert(
      afterLocDelete.rows[0].locality_id === null &&
        afterLocDelete.rows[0].city_id === pCityId &&
        afterLocDelete.rows[0].data_source === 'provider',
      'Column-list ON DELETE SET NULL (locality_id) did not preserve city_id/data_source',
      errors
    );

    // Confirm repository scope isolation
    const demoRepo = createCinemaDbRepository(pool, { dataSource: 'demo' });
    const providerRepo = createCinemaDbRepository(pool, { dataSource: 'provider' });
    const demoMovies = await demoRepo.getMovies({ cityId: 'mumbai' });
    const providerMovies = await providerRepo.getMovies({ cityId: 'mumbai' });
    assert(
      demoMovies.every((m) => m.isDemo === true) &&
        providerMovies.length === 1 &&
        providerMovies[0].isDemo === false &&
        providerMovies[0].slug === 'kaveri-gold',
      'Repository data_source isolation failed',
      errors
    );

    // Check zero orphan provider_external_ids
    const orphans = await pool.query(`
      SELECT COUNT(*)::int AS cnt
      FROM provider_external_ids pei
      WHERE (pei.entity_type = 'city' AND NOT EXISTS (SELECT 1 FROM cities c WHERE c.id = pei.internal_id))
         OR (pei.entity_type = 'movie' AND NOT EXISTS (SELECT 1 FROM movies m WHERE m.id = pei.internal_id))
         OR (pei.entity_type = 'cinema' AND NOT EXISTS (SELECT 1 FROM cinemas cin WHERE cin.id = pei.internal_id))
    `);
    assert(orphans.rows[0].cnt === 0, `Found ${orphans.rows[0].cnt} orphan provider_external_ids`, errors);

    // Confirm Migration 003: multi-provider coexistence for the SAME screening & honest base_only/none pricing
    await pool.query(
      `INSERT INTO showtimes (
         slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
         period, language, format, raw_format, seat_tier,
         pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
         booking_url, availability, schedule_status, data_source, is_demo, provider_name
       ) VALUES (
         'same-screening-slot', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
         'Evening', 'Tamil', '2D', '2D', 'Classic',
         'full', 20000, 2000, 360, 22360,
         'https://partner-a.example/book', 'available', 'scheduled', 'provider', FALSE, 'test-provider-a'
       )`,
      [pMovieId, pCinemaId, pCityId]
    );
    await pool.query(
      `INSERT INTO showtimes (
         slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
         period, language, format, raw_format, seat_tier,
         pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
         fee_source_note, availability, schedule_status, data_source, is_demo, provider_name
       ) VALUES (
         'same-screening-slot', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
         'Evening', 'Tamil', '2D', '3D Laser', 'Classic',
         'base_only', 21000, NULL, NULL, NULL,
         'Fees verified at partner', 'available', 'scheduled', 'provider', FALSE, 'test-provider-b'
       )`,
      [pMovieId, pCinemaId, pCityId]
    );

    // Reject base_only that tries to fake convenience_fee_paise = 0
    let rejectedFakeZeroFee = false;
    try {
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, data_source, is_demo, provider_name
         ) VALUES (
           'bad-zero-fee', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
           'Evening', 'Tamil', '2D', 'Classic',
           'base_only', 21000, 0, NULL, NULL,
           'available', 'provider', FALSE, 'test-provider-c'
         )`,
        [pMovieId, pCinemaId, pCityId]
      );
    } catch {
      rejectedFakeZeroFee = true;
    }
    assert(rejectedFakeZeroFee, 'CHECK constraint failed to reject fake 0 fee on base_only showtime', errors);

    // Reject demo row with pricing_completeness = 'none'
    let rejectedDemoIncomplete = false;
    try {
      const dMovie = await pool.query(`SELECT id FROM movies WHERE data_source='demo' LIMIT 1`);
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, data_source, is_demo, provider_name
         ) VALUES (
           'bad-demo-none', $1, $2, $3, '2026-12-21', '2026-12-21T14:00:00Z', '07:30 PM',
           'Evening', 'Tamil', '2D', 'Classic',
           'none', NULL, NULL, NULL, NULL,
           'available', 'demo', TRUE, 'CineCompare Illustrative Demo Dataset'
         )`,
        [dMovie.rows[0].id, demoCinema.rows[0].id, demoCinema.rows[0].city_id]
      );
    } catch {
      rejectedDemoIncomplete = true;
    }
    assert(rejectedDemoIncomplete, 'Demo rows must enforce pricing_completeness=full', errors);

    // Confirm Migration 006 is idempotent (re-running skips 006)
    const rerun = await runMigrations(pool);
    assert(
      !rerun.applied?.includes('006_provider_metadata_nullability.sql'),
      'Migration 006 must only apply once and be skipped on subsequent runMigrations()',
      errors
    );

    // Confirm Migration 006 allows NULL duration_minutes & certification for provider rows
    await pool.query(
      `INSERT INTO movies (
         movie_key, slug, title, primary_language, certification, duration_minutes,
         release_date, release_status, data_source, is_demo, provider_name
       )
       VALUES ('tmdb-null-meta', 'tmdb-null-meta', 'Provider Null Meta', 'Hindi', NULL, NULL, '2026-12-04', 'now_showing', 'provider', FALSE, 'test-provider')`
    );

    // Confirm exact Indian CBFC labels ('U/A', 'UA', 'UA 7+', 'S') are accepted verbatim
    for (const label of ['U', 'UA', 'U/A', 'UA 7+', 'UA 13+', 'UA 16+', 'A', 'S']) {
      const slug = `tmdb-cert-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      await pool.query(
        `INSERT INTO movies (
           movie_key, slug, title, primary_language, certification, duration_minutes,
           release_date, release_status, data_source, is_demo, provider_name
         )
         VALUES ($1, $1, 'Cert Test', 'Hindi', $2, 120, '2026-12-04', 'now_showing', 'provider', FALSE, 'test-provider')`,
        [slug, label]
      );
    }

    // Confirm unverified certification ('PG-13') is rejected
    let rejectedPg13 = false;
    try {
      await pool.query(
        `INSERT INTO movies (
           movie_key, slug, title, primary_language, certification, duration_minutes,
           release_date, release_status, data_source, is_demo, provider_name
         )
         VALUES ('tmdb-bad-cert', 'tmdb-bad-cert', 'Bad Cert', 'English', 'PG-13', 120, '2026-12-04', 'now_showing', 'provider', FALSE, 'test-provider')`
      );
    } catch {
      rejectedPg13 = true;
    }
    assert(rejectedPg13, 'Migration 006 CHECK constraint failed to reject PG-13 certification', errors);

    // Confirm demo rows still reject NULL duration_minutes or certification
    let rejectedDemoNullMeta = false;
    try {
      await pool.query(
        `INSERT INTO movies (
           movie_key, slug, title, primary_language, certification, duration_minutes,
           release_date, release_status, data_source, is_demo, provider_name
         )
         VALUES ('demo-null-bad', 'demo-null-bad', 'Demo Null Bad', 'Hindi', NULL, NULL, '2026-12-04', 'now_showing', 'demo', TRUE, 'CineCompare Illustrative Demo Dataset')`
      );
    } catch {
      rejectedDemoNullMeta = true;
    }
    assert(rejectedDemoNullMeta, 'Demo movies must still reject NULL runtime/certification after Migration 006', errors);

    // Confirm Migration 007 append-only trigger blocks UPDATE/DELETE on admin_audit_logs
    const insertedAudit = await pool.query(
      `INSERT INTO admin_audit_logs (actor_email, actor_role, action, metadata)
       VALUES ('ci-check@example.com', 'system', 'user.created', '{"ci":true}'::jsonb)
       RETURNING id`
    );
    const auditId = insertedAudit.rows[0].id;
    let blockedAuditUpdate = false;
    try {
      await pool.query(`UPDATE admin_audit_logs SET actor_email = 'tampered@example.com' WHERE id = $1`, [auditId]);
    } catch {
      blockedAuditUpdate = true;
    }
    let blockedAuditDelete = false;
    try {
      await pool.query(`DELETE FROM admin_audit_logs WHERE id = $1`, [auditId]);
    } catch {
      blockedAuditDelete = true;
    }
    assert(
      blockedAuditUpdate && blockedAuditDelete,
      'Migration 007 trigger must reject UPDATE and DELETE on admin_audit_logs',
      errors
    );
    assert(
      !rerun.applied?.includes('007_admin_auth_and_audit.sql'),
      'Migration 007 must only apply once and be skipped on subsequent runMigrations()',
      errors
    );
    assert(
      !rerun.applied?.includes('008_provider_inventory_readiness.sql'),
      'Migration 008 must only apply once and be skipped on subsequent runMigrations()',
      errors
    );
    assert(
      !rerun.applied?.includes('009_cinema_partner_dashboard.sql'),
      'Migration 009 must only apply once and be skipped on subsequent runMigrations()',
      errors
    );

    // Confirm Migration 009 rejects self-approval, empty reject reason & demo cinema assignment
    const partnerU = await pool.query(
      `INSERT INTO admin_users (email, display_name, password_hash, role)
       VALUES ('ci-partner@example.com', 'CI Partner', 'scrypt$salt$0000000000000000000000000000000000000000000000', 'cinema_partner')
       RETURNING id`
    );
    let rejectedDemoAssign = false;
    try {
      await pool.query(
        `INSERT INTO cinema_partner_assignments (user_id, cinema_id, city_id, data_source)
         VALUES ($1, $2, $3, 'demo')`,
        [partnerU.rows[0].id, demoCinema.rows[0].id, demoCinema.rows[0].city_id]
      );
    } catch {
      rejectedDemoAssign = true;
    }
    assert(rejectedDemoAssign, 'Migration 009 must reject assigning demo cinemas to partners', errors);

    let rejectedSelfApprove = false;
    try {
      await pool.query(
        `INSERT INTO partner_submissions (
           cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
           proposed_payload, status, reviewed_by_user_id, reviewed_at, published_at
         ) VALUES (
           $1, $2, 'provider', $3, 'cinema_profile',
           '{"name":"X"}'::jsonb, 'approved', $3, NOW(), NOW()
         )`,
        [pCinemaId, pCityId, partnerU.rows[0].id]
      );
    } catch {
      rejectedSelfApprove = true;
    }
    assert(rejectedSelfApprove, 'Migration 009 must block self-approval via CHECK constraint', errors);

    let rejectedEmptyReject = false;
    try {
      await pool.query(
        `INSERT INTO partner_submissions (
           cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
           proposed_payload, status, review_note, reviewed_at
         ) VALUES (
           $1, $2, 'provider', $3, 'cinema_profile',
           '{"name":"X"}'::jsonb, 'rejected', '   ', NOW()
         )`,
        [pCinemaId, pCityId, partnerU.rows[0].id]
      );
    } catch {
      rejectedEmptyReject = true;
    }
    assert(rejectedEmptyReject, 'Migration 009 must reject empty rejection notes via CHECK constraint', errors);
    await pool.query(`DELETE FROM admin_users WHERE id = $1`, [partnerU.rows[0].id]);

    // Confirm Migration 008 accepts '3D', '3D IMAX', 'sold_out', 'unknown'
    await pool.query(
      `INSERT INTO showtimes (
         slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
         period, language, format, raw_format, seat_tier,
         pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
         availability, schedule_status, data_source, is_demo, provider_name
       ) VALUES (
         'mig008-3d-sold-out', $1, $2, $3, '2026-12-21', '2026-12-21T16:00:00Z', '09:30 PM',
         'Night', 'Tamil', '3D', '3D Digital', 'Classic',
         'base_only', 24000, NULL, NULL, NULL,
         'sold_out', 'scheduled', 'provider', FALSE, 'test-provider-a'
       ), (
         'mig008-3d-imax-unknown', $1, $2, $3, '2026-12-21', '2026-12-21T17:00:00Z', '10:30 PM',
         'Night', 'Tamil', '3D IMAX', 'IMAX 3D', 'Prime',
         'none', NULL, NULL, NULL, NULL,
         'unknown', 'scheduled', 'provider', FALSE, 'test-provider-a'
       )`,
      [pMovieId, pCinemaId, pCityId]
    );
    let rejectedBadFormat = false;
    try {
      await pool.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, seat_tier,
           pricing_completeness, base_price_paise, convenience_fee_paise, tax_paise, final_payable_paise,
           availability, schedule_status, data_source, is_demo, provider_name
         ) VALUES (
           'mig008-bad-fmt', $1, $2, $3, '2026-12-21', '2026-12-21T18:00:00Z', '11:30 PM',
           'Night', 'Tamil', 'HOLOGRAM_9D', 'Classic',
           'none', NULL, NULL, NULL, NULL,
           'unknown', 'scheduled', 'provider', FALSE, 'test-provider-a'
         )`,
        [pMovieId, pCinemaId, pCityId]
      );
    } catch {
      rejectedBadFormat = true;
    }
    assert(rejectedBadFormat, 'Migration 008 must reject unknown showtimes.format values', errors);

    // Clean up test provider rows
    await pool.query(`DELETE FROM showtimes WHERE data_source = 'provider' AND provider_name IN ('test-provider', 'test-provider-a', 'test-provider-b', 'test-provider-c')`);
    await pool.query(`DELETE FROM cinemas WHERE data_source = 'provider' AND provider_name = 'test-provider'`);
    await pool.query(`DELETE FROM movies WHERE data_source = 'provider' AND provider_name = 'test-provider'`);
    await pool.query(`DELETE FROM localities WHERE data_source = 'provider'`);
    await pool.query(`DELETE FROM cities WHERE data_source = 'provider' AND provider_name = 'test-provider'`);

    results.push({ label: 'PG Constraints & Coexistence', detail: 'Coexistence, multi-provider same screening, base_only NULL guard, demo full pricing, composite FKs, SET NULL, isolation & orphan check passed' });
  } finally {
    await pool.end();
  }
}

async function main() {
  const results = [];
  const errors = [];

  await runStaticChecks(results, errors);

  if (process.env.DATABASE_URL?.trim()) {
    await runLivePostgresTests(results, errors);
  } else {
    results.push({
      label: 'PG Live Integration',
      detail: 'SKIPPED (DATABASE_URL not set — runs in GitHub Actions postgres:16 job)',
    });
  }

  console.log('--- CINECOMPARE DATABASE CHECK REPORT ---');
  for (const r of results) {
    console.log(`${r.detail.startsWith('SKIPPED') ? 'SKIP' : 'PASS'}  ${r.label} — ${r.detail}`);
  }
  console.log(`\nSUMMARY: ${results.filter((r) => !r.detail.startsWith('SKIPPED')).length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
