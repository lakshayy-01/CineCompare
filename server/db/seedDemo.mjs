import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createDbPool, describeDbTarget } from './client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const DEMO_SOURCE = 'demo';
const DEMO_PROVIDER_NAME = 'CineCompare Illustrative Demo Dataset';

function toSlug(input) {
  return String(input)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toPaise(inr) {
  if (inr === null || inr === undefined) return null;
  return Math.round(Number(inr) * 100);
}

/**
 * Converts a YYYY-MM-DD IST calendar date + "07:45 PM" time string into a UTC ISO timestamp.
 */
function istDateTimeToUtcIso(dateKey, displayTime) {
  const match = String(displayTime).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) {
    throw new Error(`Unrecognized showtime format "${displayTime}" for date "${dateKey}".`);
  }
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = match[3].toUpperCase();
  if (meridiem === 'PM' && hour < 12) hour += 12;
  if (meridiem === 'AM' && hour === 12) hour = 0;

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  // Asia/Kolkata is fixed UTC+05:30 with no DST
  return new Date(`${dateKey}T${hh}:${mm}:00+05:30`).toISOString();
}

/**
 * Loads the canonical demo dataset through Vite SSR so the seeder stays 100%
 * synchronized with src/data/demoData.ts, calculateDemoPricing(), and IST dates.
 */
async function loadCanonicalDemoDataset(daysAhead = 6) {
  const vite = await createServer({
    root: projectRoot,
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    logLevel: 'error',
  });

  try {
    const dd = await vite.ssrLoadModule('/src/data/demoData.ts');
    const datesMod = await vite.ssrLoadModule('/src/utils/dates.ts');
    const dateOptions = datesMod.buildUpcomingDateOptions(daysAhead);
    const cityIds = dd.DEMO_CITIES.map((c) => c.id);

    const showtimes = [];
    for (const dateOpt of dateOptions) {
      for (const cityId of cityIds) {
        const cityMap = dd.generateCityShowtimesMap({
          cityId,
          dateKey: dateOpt.key,
        });
        for (const entries of Object.values(cityMap)) {
          for (const entry of entries) {
            showtimes.push({
              slotKey: entry.key,
              movieKey: entry.movie.id,
              cinemaKey: entry.cinema.id,
              cityKey: entry.cityId,
              showDate: entry.dateKey,
              startsAt: istDateTimeToUtcIso(entry.dateKey, entry.slot.time),
              displayTime: entry.slot.time,
              period: entry.slot.period,
              language: entry.language,
              format: entry.slot.format,
              screenLabel: entry.slot.screenLabel ?? null,
              seatTier: entry.slot.seatTier,
              basePricePaise: toPaise(entry.slot.basePriceInr),
              convenienceFeePaise: toPaise(entry.slot.convenienceFeeInr),
              taxPaise: toPaise(entry.slot.taxesInr),
              finalPayablePaise: toPaise(entry.slot.finalPayableInr),
              availability: entry.slot.availability,
              seatsNote: entry.slot.seatsNote,
            });
          }
        }
      }
    }

    return {
      cities: dd.DEMO_CITIES,
      cinemas: dd.DEMO_CINEMAS,
      movies: dd.DEMO_MOVIES,
      dateOptions,
      showtimes,
    };
  } finally {
    await vite.close();
  }
}

/**
 * Safety guard: demo seeding must NEVER target or mutate provider records.
 */
export function assertDemoSeedGuard(options = {}) {
  if (options.dataSource && options.dataSource !== DEMO_SOURCE) {
    throw new Error(
      `Refusing to run demo seeder with dataSource="${options.dataSource}". Demo seeding may ONLY write data_source="demo".`
    );
  }
  const envScope = process.env.CINECOMPARE_DB_DATA_SCOPE;
  if (envScope && envScope.trim().toLowerCase() === 'provider' && !options.allowWhenProviderScope) {
    throw new Error(
      'Refusing to run demo seeder while CINECOMPARE_DB_DATA_SCOPE=provider.'
    );
  }
}

/**
 * Idempotently seeds ONLY data_source='demo' records inside a transaction,
 * logging every execution in sync_runs.
 */
export async function seedDemoDatabase(pool, options = {}) {
  assertDemoSeedGuard(options);
  const resetDemo = Boolean(options.resetDemo);
  const daysAhead = Number.isInteger(options.daysAhead) && options.daysAhead > 0 ? options.daysAhead : 6;
  const dataset = options.dataset ?? (await loadCanonicalDemoDataset(daysAhead));

  const client = await pool.connect();
  let syncRunId = null;

  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO provider_registry (
         provider_name, data_source, is_demo, display_name, capabilities,
         ttl_minutes, is_enabled, last_attempt_at
       )
       VALUES (
         $1, $2, TRUE, 'CineCompare Demo Dataset',
         '{"hasMetadata":true,"hasShowtimes":true,"hasBasePrice":true,"hasConvenienceFee":true,"hasTaxes":true,"hasDeepLink":false}'::jsonb,
         1440, TRUE, NOW()
       )
       ON CONFLICT (provider_name) DO UPDATE SET
         last_attempt_at = NOW(),
         is_enabled = TRUE`,
      [DEMO_PROVIDER_NAME, DEMO_SOURCE]
    );

    const runRes = await client.query(
      `INSERT INTO sync_runs (provider_name, data_source, is_demo, sync_scope, status)
       VALUES ($1, $2, TRUE, $3, 'running')
       RETURNING id`,
      [DEMO_PROVIDER_NAME, DEMO_SOURCE, resetDemo ? 'reset_and_full_seed' : 'full_seed']
    );
    syncRunId = runRes.rows[0].id;

    if (resetDemo) {
      // Strictly removes demo rows ONLY — provider rows are never touched.
      await client.query(`DELETE FROM provider_external_ids WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM showtimes WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM movie_city_availability WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM cinemas WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM localities WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM movies WHERE data_source = $1`, [DEMO_SOURCE]);
      await client.query(`DELETE FROM cities WHERE data_source = $1`, [DEMO_SOURCE]);
    }

    let recordsRead = 0;
    let recordsUpserted = 0;

    // 1. Cities & Localities
    const cityUuidByKey = new Map();
    const localityUuidByCityAndName = new Map();

    for (const city of dataset.cities) {
      recordsRead++;
      const res = await client.query(
        `INSERT INTO cities (
           city_key, name, state, lat, lng, aliases, timezone, is_active,
           data_source, is_demo, provider_name
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'Asia/Kolkata', TRUE, $7, TRUE, $8)
         ON CONFLICT (city_key, data_source) DO UPDATE SET
           name = EXCLUDED.name,
           state = EXCLUDED.state,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           aliases = EXCLUDED.aliases,
           is_active = TRUE,
           provider_name = EXCLUDED.provider_name
         RETURNING id`,
        [
          city.id,
          city.name,
          city.state,
          city.coordinates.lat,
          city.coordinates.lng,
          city.aliases ?? [],
          DEMO_SOURCE,
          DEMO_PROVIDER_NAME,
        ]
      );
      const cityUuid = res.rows[0].id;
      cityUuidByKey.set(city.id, cityUuid);
      recordsUpserted++;

      await client.query(
        `INSERT INTO provider_external_ids (
           provider_name, data_source, entity_type, internal_id, external_id, external_slug, last_seen_at
         )
         VALUES ($1, $2, 'city', $3, $4, $4, NOW())
         ON CONFLICT (provider_name, data_source, entity_type, external_id) DO UPDATE SET
           internal_id = EXCLUDED.internal_id,
           last_seen_at = NOW()`,
        [DEMO_PROVIDER_NAME, DEMO_SOURCE, cityUuid, city.id]
      );

      for (const loc of city.localities) {
        recordsRead++;
        const locSlug = toSlug(loc.name);
        const isPopular = city.popularLocalities.includes(loc.name);
        const locRes = await client.query(
          `INSERT INTO localities (
             city_id, slug, name, lat, lng, is_popular, data_source, is_demo
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
           ON CONFLICT (city_id, slug, data_source) DO UPDATE SET
             name = EXCLUDED.name,
             lat = EXCLUDED.lat,
             lng = EXCLUDED.lng,
             is_popular = EXCLUDED.is_popular
           RETURNING id`,
          [cityUuid, locSlug, loc.name, loc.coordinates.lat, loc.coordinates.lng, isPopular, DEMO_SOURCE]
        );
        localityUuidByCityAndName.set(
          `${city.id}:${loc.name.toLowerCase()}`,
          locRes.rows[0].id
        );
        recordsUpserted++;
      }
    }

    // 2. Movies & Movie-City Availability
    const movieUuidByKey = new Map();
    for (const movie of dataset.movies) {
      recordsRead++;
      const res = await client.query(
        `INSERT INTO movies (
           movie_key, slug, title, tagline, synopsis, genres, languages, primary_language,
           formats, rating, certification, duration_minutes, release_date, release_status,
           poster_url, backdrop_url, poster_theme, hero_layout, director, cast_names,
           is_featured, is_trending, seed_base_price_paise, accent_color,
           data_source, is_demo, provider_name, last_synced_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18, $19, $20,
           $21, $22, $23, $24,
           $25, TRUE, $26, NOW()
         )
         ON CONFLICT (movie_key, data_source) DO UPDATE SET
           slug = EXCLUDED.slug,
           title = EXCLUDED.title,
           tagline = EXCLUDED.tagline,
           synopsis = EXCLUDED.synopsis,
           genres = EXCLUDED.genres,
           languages = EXCLUDED.languages,
           primary_language = EXCLUDED.primary_language,
           formats = EXCLUDED.formats,
           rating = EXCLUDED.rating,
           certification = EXCLUDED.certification,
           duration_minutes = EXCLUDED.duration_minutes,
           release_date = EXCLUDED.release_date,
           release_status = EXCLUDED.release_status,
           poster_url = EXCLUDED.poster_url,
           backdrop_url = EXCLUDED.backdrop_url,
           poster_theme = EXCLUDED.poster_theme,
           hero_layout = EXCLUDED.hero_layout,
           director = EXCLUDED.director,
           cast_names = EXCLUDED.cast_names,
           is_featured = EXCLUDED.is_featured,
           is_trending = EXCLUDED.is_trending,
           seed_base_price_paise = EXCLUDED.seed_base_price_paise,
           accent_color = EXCLUDED.accent_color,
           last_synced_at = NOW()
         RETURNING id`,
        [
          movie.id,
          movie.slug,
          movie.title,
          movie.tagline,
          movie.synopsis,
          movie.genres,
          movie.languages,
          movie.primaryLanguage,
          movie.formats,
          movie.rating,
          movie.certification,
          movie.durationMinutes,
          movie.releaseDate,
          movie.releaseStatus,
          movie.posterUrl,
          movie.backdropUrl,
          movie.posterTheme ? JSON.stringify(movie.posterTheme) : null,
          movie.heroLayout ?? null,
          movie.director,
          movie.cast,
          movie.isFeatured,
          movie.isTrending,
          toPaise(movie.startingPriceInr),
          movie.accentColor,
          DEMO_SOURCE,
          DEMO_PROVIDER_NAME,
        ]
      );
      const movieUuid = res.rows[0].id;
      movieUuidByKey.set(movie.id, movieUuid);
      recordsUpserted++;

      await client.query(
        `INSERT INTO provider_external_ids (
           provider_name, data_source, entity_type, internal_id, external_id, external_slug, last_seen_at
         )
         VALUES ($1, $2, 'movie', $3, $4, $5, NOW())
         ON CONFLICT (provider_name, data_source, entity_type, external_id) DO UPDATE SET
           internal_id = EXCLUDED.internal_id,
           external_slug = EXCLUDED.external_slug,
           last_seen_at = NOW()`,
        [DEMO_PROVIDER_NAME, DEMO_SOURCE, movieUuid, movie.id, movie.slug]
      );

      for (const cityKey of movie.availableCityIds) {
        const cityUuid = cityUuidByKey.get(cityKey);
        if (!cityUuid) continue;
        await client.query(
          `INSERT INTO movie_city_availability (movie_id, city_id, data_source)
           VALUES ($1, $2, $3)
           ON CONFLICT (movie_id, city_id, data_source) DO NOTHING`,
          [movieUuid, cityUuid, DEMO_SOURCE]
        );
      }
    }

    // 3. Cinemas
    const cinemaUuidByKey = new Map();
    for (const cinema of dataset.cinemas) {
      recordsRead++;
      const cityUuid = cityUuidByKey.get(cinema.cityId);
      if (!cityUuid) continue;
      const localityUuid =
        localityUuidByCityAndName.get(`${cinema.cityId}:${cinema.area.toLowerCase()}`) ?? null;

      const res = await client.query(
        `INSERT INTO cinemas (
           cinema_key, city_id, locality_id, name, brand, is_brand_verified,
           area, address, lat, lng, formats, amenities, rating,
           base_fee_note, avg_convenience_fee_paise, screen_count, is_active,
           data_source, source_type, is_demo, provider_name, last_synced_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, TRUE,
           $17, $17, TRUE, $18, NOW()
         )
         ON CONFLICT (cinema_key, data_source) DO UPDATE SET
           city_id = EXCLUDED.city_id,
           locality_id = EXCLUDED.locality_id,
           name = EXCLUDED.name,
           brand = EXCLUDED.brand,
           is_brand_verified = EXCLUDED.is_brand_verified,
           area = EXCLUDED.area,
           address = EXCLUDED.address,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           formats = EXCLUDED.formats,
           amenities = EXCLUDED.amenities,
           rating = EXCLUDED.rating,
           base_fee_note = EXCLUDED.base_fee_note,
           avg_convenience_fee_paise = EXCLUDED.avg_convenience_fee_paise,
           screen_count = EXCLUDED.screen_count,
           is_active = TRUE,
           source_type = EXCLUDED.source_type,
           last_synced_at = NOW()
         RETURNING id`,
        [
          cinema.id,
          cityUuid,
          localityUuid,
          cinema.name,
          cinema.brand ?? null,
          Boolean(cinema.isBrandVerified),
          cinema.area,
          cinema.address ?? null,
          cinema.coordinates.lat,
          cinema.coordinates.lng,
          cinema.formats,
          cinema.amenities,
          cinema.rating,
          cinema.baseFeeNote,
          toPaise(cinema.avgConvenienceFeeInr),
          cinema.screenCount,
          DEMO_SOURCE,
          DEMO_PROVIDER_NAME,
        ]
      );
      const cinemaUuid = res.rows[0].id;
      cinemaUuidByKey.set(cinema.id, cinemaUuid);
      recordsUpserted++;

      await client.query(
        `INSERT INTO provider_external_ids (
           provider_name, data_source, entity_type, internal_id, external_id, external_slug, last_seen_at
         )
         VALUES ($1, $2, 'cinema', $3, $4, $4, NOW())
         ON CONFLICT (provider_name, data_source, entity_type, external_id) DO UPDATE SET
           internal_id = EXCLUDED.internal_id,
           last_seen_at = NOW()`,
        [DEMO_PROVIDER_NAME, DEMO_SOURCE, cinemaUuid, cinema.id]
      );
    }

    // 4. Showtimes (integer paise; engine enforces final_payable_paise = base + fee + tax)
    for (const st of dataset.showtimes) {
      recordsRead++;
      const movieUuid = movieUuidByKey.get(st.movieKey);
      const cinemaUuid = cinemaUuidByKey.get(st.cinemaKey);
      const cityUuid = cityUuidByKey.get(st.cityKey);
      if (!movieUuid || !cinemaUuid || !cityUuid) continue;

      await client.query(
        `INSERT INTO showtimes (
           slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
           period, language, format, raw_format, screen_label, seat_tier,
           pricing_completeness, currency, base_price_paise, convenience_fee_paise,
           tax_paise, final_payable_paise, availability, seats_note,
           schedule_status, is_active,
           data_source, source_type, is_demo, provider_name, sync_run_id, fetched_at, last_seen_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $10, $11, $12,
           'full', 'INR', $13, $14,
           $15, $16, $17, $18,
           'scheduled', TRUE,
           $19, $19, TRUE, $20, $21, NOW(), NOW()
         )
         ON CONFLICT (slot_key, provider_name, data_source) DO UPDATE SET
           starts_at = EXCLUDED.starts_at,
           display_time = EXCLUDED.display_time,
           period = EXCLUDED.period,
           format = EXCLUDED.format,
           raw_format = EXCLUDED.raw_format,
           screen_label = EXCLUDED.screen_label,
           seat_tier = EXCLUDED.seat_tier,
           pricing_completeness = 'full',
           currency = 'INR',
           base_price_paise = EXCLUDED.base_price_paise,
           convenience_fee_paise = EXCLUDED.convenience_fee_paise,
           tax_paise = EXCLUDED.tax_paise,
           final_payable_paise = EXCLUDED.final_payable_paise,
           availability = EXCLUDED.availability,
           seats_note = EXCLUDED.seats_note,
           schedule_status = 'scheduled',
           is_active = TRUE,
           source_type = EXCLUDED.source_type,
           sync_run_id = EXCLUDED.sync_run_id,
           fetched_at = NOW(),
           last_seen_at = NOW()`,
        [
          st.slotKey,
          movieUuid,
          cinemaUuid,
          cityUuid,
          st.showDate,
          st.startsAt,
          st.displayTime,
          st.period,
          st.language,
          st.format,
          st.screenLabel,
          st.seatTier,
          st.basePricePaise,
          st.convenienceFeePaise,
          st.taxPaise,
          st.finalPayablePaise,
          st.availability,
          st.seatsNote,
          DEMO_SOURCE,
          DEMO_PROVIDER_NAME,
          syncRunId,
        ]
      );
      recordsUpserted++;
    }

    await client.query(
      `UPDATE sync_runs
       SET status = 'succeeded',
           finished_at = NOW(),
           records_read = $2,
           records_upserted = $3
       WHERE id = $1`,
      [syncRunId, recordsRead, recordsUpserted]
    );
    await client.query(
      `UPDATE provider_registry
       SET last_success_at = NOW(),
           consecutive_failures = 0,
           backoff_until = NULL
       WHERE provider_name = $1`,
      [DEMO_PROVIDER_NAME]
    );

    await client.query('COMMIT');
    return {
      syncRunId,
      dataSource: DEMO_SOURCE,
      recordsRead,
      recordsUpserted,
      cities: dataset.cities.length,
      movies: dataset.movies.length,
      cinemas: dataset.cinemas.length,
      showtimes: dataset.showtimes.length,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    if (syncRunId) {
      // Best-effort sanitized failure log (never include credentials or raw SQL)
      await pool
        .query(
          `UPDATE sync_runs
           SET status = 'failed',
               finished_at = NOW(),
               error_count = 1,
               error_summary = $2
           WHERE id = $1`,
          [syncRunId, JSON.stringify({ code: err.code ?? 'SEED_ERROR', message: err.message })]
        )
        .catch(() => {});
    }
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const resetDemo = process.argv.includes('--reset-demo');
  const daysArg = process.argv.find((a) => a.startsWith('--days='));
  const daysAhead = daysArg ? Number(daysArg.split('=')[1]) : 6;
  const target = describeDbTarget();
  const pool = createDbPool();

  try {
    console.log(
      `[db:seed:demo] Seeding data_source="demo" into ${target?.host}:${target?.port}/${target?.database} (days=${daysAhead}, reset=${resetDemo})...`
    );
    const summary = await seedDemoDatabase(pool, { resetDemo, daysAhead });
    console.log('[db:seed:demo] Complete:', JSON.stringify(summary));
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[db:seed:demo] ERROR:', err.message);
    process.exit(1);
  });
}
