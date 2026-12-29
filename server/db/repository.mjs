import { sanitizeBookingUrl } from '../sync/contracts.mjs';
import { resolveDbDataScope, resolveStaleAfterMinutes } from './client.mjs';

const APP_TIMEZONE = 'Asia/Kolkata';

const IST_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const UTC_WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });
const UTC_MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' });

function fromPaise(paise) {
  if (paise === null || paise === undefined) return null;
  return Number(paise) / 100;
}

function haversineKm(a, b) {
  if (
    !a ||
    !b ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    !Number.isFinite(b.lat) ||
    !Number.isFinite(b.lng)
  ) {
    return NaN;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * 10) / 10;
}

function getTodayIstDateKey(now = new Date()) {
  const parts = IST_PARTS.formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function formatIsoDate(dateKey, todayKey = getTodayIstDateKey()) {
  const iso = dateKey instanceof Date ? dateKey.toISOString().slice(0, 10) : String(dateKey).slice(0, 10);
  const [y, m, d] = iso.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayLabel = iso === todayKey ? 'Today' : UTC_WEEKDAY.format(utc);
  const dateNum = String(d).padStart(2, '0');
  const monthLabel = UTC_MONTH.format(utc);
  return { key: iso, dayLabel, dateNum, monthLabel, label: `${dayLabel}, ${dateNum} ${monthLabel}` };
}

function buildSourceMeta(
  { isDemo, providerName, sourceType, fetchedAt, attributionText, attributionUrl, pricingCompleteness },
  staleAfterMinutes
) {
  const isoFetchedAt = fetchedAt ? new Date(fetchedAt).toISOString() : new Date().toISOString();
  const ageMs = fetchedAt ? Date.now() - new Date(fetchedAt).getTime() : Infinity;
  const isStale = !Number.isFinite(ageMs) || ageMs > staleAfterMinutes * 60 * 1000;
  const resolvedSourceType =
    sourceType ??
    (isDemo
      ? 'demo'
      : providerName === 'cinema-partner'
        ? 'partner'
        : 'external_provider');
  return {
    isDemo: Boolean(isDemo),
    sourceType: resolvedSourceType,
    providerName: providerName || (isDemo ? 'CineCompare Illustrative Demo Dataset' : 'Configured Provider'),
    fetchedAt: isoFetchedAt,
    isStale,
    ...(attributionText ? { attributionText } : {}),
    ...(attributionUrl ? { attributionUrl } : {}),
    ...(pricingCompleteness ? { pricingCompleteness } : {}),
  };
}

function formatReleaseDateLabel(dateValue) {
  const iso = dateValue instanceof Date ? dateValue.toISOString().slice(0, 10) : String(dateValue).slice(0, 10);
  const [y, m, d] = iso.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return `${d} ${UTC_MONTH.format(utc)} ${y}`;
}

function mapMovieRow(row, availableCityKeys, lowestPriceInfo, staleAfterMinutes) {
  const releaseIso =
    row.release_date instanceof Date
      ? row.release_date.toISOString().slice(0, 10)
      : String(row.release_date).slice(0, 10);

  return {
    id: row.movie_key,
    slug: row.slug,
    title: row.title,
    tagline: row.tagline,
    synopsis: row.synopsis,
    genres: row.genres ?? [],
    languages: row.languages ?? [],
    primaryLanguage: row.primary_language,
    rating: row.rating !== null && row.rating !== undefined ? Number(row.rating) : null,
    certification: row.certification ?? null,
    durationMinutes:
      row.duration_minutes !== null && row.duration_minutes !== undefined
        ? Number(row.duration_minutes)
        : null,
    releaseYear: Number(releaseIso.slice(0, 4)),
    releaseDate: releaseIso,
    releaseDateLabel: formatReleaseDateLabel(releaseIso),
    releaseStatus: row.release_status,
    availableCityIds: availableCityKeys,
    formats: row.formats ?? [],
    posterUrl: row.poster_url ?? null,
    backdropUrl: row.backdrop_url ?? null,
    posterTheme: row.poster_theme ?? undefined,
    heroLayout: row.hero_layout ?? undefined,
    director: row.director,
    cast: row.cast_names ?? [],
    isFeatured: Boolean(row.is_featured),
    isTrending: Boolean(row.is_trending),
    startingPriceInr: fromPaise(row.seed_base_price_paise),
    lowestTotalInr: lowestPriceInfo ? lowestPriceInfo.lowestTotalInr : undefined,
    lowestTotalCityId: lowestPriceInfo ? lowestPriceInfo.cityKey : undefined,
    lowestTotalInSelectedCity: lowestPriceInfo ? lowestPriceInfo.inSelectedCity : undefined,
    accentColor: row.accent_color,
    isDemo: Boolean(row.is_demo),
    sourceMeta: buildSourceMeta(
      {
        isDemo: row.is_demo,
        sourceType: row.source_type,
        providerName: row.provider_name,
        fetchedAt: row.last_synced_at ?? row.updated_at,
        attributionText: row.attribution_text,
        attributionUrl: row.attribution_url,
      },
      staleAfterMinutes
    ),
  };
}

function mapCinemaRow(row, originCoords, originLabel, localityFilter, startingTotalPaise, staleAfterMinutes) {
  const coords = { lat: Number(row.lat), lng: Number(row.lng) };
  const distanceKm = originCoords ? haversineKm(originCoords, coords) : NaN;
  const isInSelectedLocality =
    localityFilter && localityFilter !== 'All areas'
      ? String(row.area).toLowerCase() === localityFilter.toLowerCase()
      : false;

  return {
    id: row.cinema_key,
    name: row.name,
    brand: row.brand ?? undefined,
    isBrandVerified: Boolean(row.is_brand_verified),
    address: row.address ?? undefined,
    area: row.area,
    cityId: row.city_key,
    coordinates: coords,
    distanceKm,
    distanceOriginLabel: originLabel ?? undefined,
    isInSelectedLocality,
    formats: row.formats ?? [],
    amenities: row.amenities ?? [],
    rating: row.rating !== null && row.rating !== undefined ? Number(row.rating) : null,
    baseFeeNote: row.base_fee_note,
    startingTotalInr: fromPaise(startingTotalPaise),
    avgConvenienceFeeInr: fromPaise(row.avg_convenience_fee_paise),
    screenCount:
      row.screen_count !== null && row.screen_count !== undefined
        ? Number(row.screen_count)
        : null,
    officialBookingUrl: sanitizeBookingUrl(row.official_booking_url),
    isDemo: Boolean(row.is_demo),
    sourceMeta: buildSourceMeta(
      {
        isDemo: row.is_demo,
        sourceType: row.source_type,
        providerName: row.provider_name,
        fetchedAt: row.last_synced_at ?? row.updated_at,
        attributionText: row.attribution_text,
        attributionUrl: row.attribution_url,
      },
      staleAfterMinutes
    ),
  };
}

function mapShowtimeSlot(row) {
  const completeness = row.pricing_completeness ?? 'full';
  const basePriceInr = fromPaise(row.base_price_paise);
  const convenienceFeeInr = fromPaise(row.convenience_fee_paise);
  const taxesInr = fromPaise(row.tax_paise);
  const finalPayableInr = fromPaise(row.final_payable_paise);

  return {
    id: row.slot_key,
    time: row.display_time,
    period: row.period,
    format: row.format,
    rawFormat: row.raw_format ?? null,
    screenLabel: row.screen_label ?? undefined,
    seatTier: row.seat_tier,
    // Keep numeric fields ONLY when actually present; missing fees/taxes stay null
    // inside pricingDetails and are NEVER misrepresented as ₹0.
    basePriceInr,
    convenienceFeeInr,
    taxesInr,
    finalPayableInr,
    pricingCompleteness: completeness,
    pricingDetails: {
      completeness,
      currency: row.currency ?? 'INR',
      basePriceInr,
      convenienceFeeInr,
      taxesInr,
      finalPayableInr,
      feeSourceNote: row.fee_source_note ?? null,
    },
    providerName: row.provider_name,
    bookingUrl: row.booking_url ?? null,
    scheduleStatus: row.schedule_status ?? 'scheduled',
    availability: row.availability,
    seatsNote: row.seats_note,
  };
}

/**
 * Parameterized, source-scoped PostgreSQL repository mirroring the exact
 * CinemaDataAdapter contract. NEVER mixes 'demo' and 'provider' records and
 * NEVER falls back from 'provider' to 'demo'.
 */
export function createCinemaDbRepository(pool, options = {}) {
  const dataSource = resolveDbDataScope(options.dataSource);
  const staleAfterMinutes = options.staleAfterMinutes ?? resolveStaleAfterMinutes();

  async function resolveOrigin(cityKey, locality, coords) {
    const cityRes = await pool.query(
      `SELECT id, city_key, name, lat, lng FROM cities
       WHERE city_key = $1 AND data_source = $2 AND is_active = TRUE
       LIMIT 1`,
      [cityKey, dataSource]
    );
    const city = cityRes.rows[0];
    if (!city) return null;

    if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
      return { city, coords, label: undefined };
    }

    if (locality && locality !== 'All areas') {
      const locRes = await pool.query(
        `SELECT name, lat, lng FROM localities
         WHERE city_id = $1 AND data_source = $2 AND lower(name) = lower($3)
         LIMIT 1`,
        [city.id, dataSource, locality]
      );
      if (locRes.rows[0]) {
        return {
          city,
          coords: { lat: Number(locRes.rows[0].lat), lng: Number(locRes.rows[0].lng) },
          label: locRes.rows[0].name,
        };
      }
    }

    return {
      city,
      coords: { lat: Number(city.lat), lng: Number(city.lng) },
      label: `${city.name} center`,
    };
  }

  async function getAvailabilityMap() {
    const res = await pool.query(
      `SELECT m.movie_key, c.city_key
       FROM movie_city_availability mca
       JOIN movies m ON m.id = mca.movie_id AND m.data_source = mca.data_source
       JOIN cities c ON c.id = mca.city_id AND c.data_source = mca.data_source
       WHERE mca.data_source = $1`,
      [dataSource]
    );
    const map = new Map();
    for (const r of res.rows) {
      if (!map.has(r.movie_key)) map.set(r.movie_key, []);
      map.get(r.movie_key).push(r.city_key);
    }
    return map;
  }

  async function getLowestTotalsByMovie(cityKey, dateKey) {
    const targetDate = dateKey || getTodayIstDateKey();
    const res = await pool.query(
      `SELECT m.movie_key,
              MIN(s.final_payable_paise) FILTER (WHERE c.city_key = $2) AS city_min_paise,
              MIN(s.final_payable_paise) AS global_min_paise
       FROM showtimes s
       JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
       JOIN cities c ON c.id = s.city_id AND c.data_source = s.data_source
       WHERE s.data_source = $1
         AND s.is_active = TRUE
         AND s.schedule_status = 'scheduled'
         AND s.pricing_completeness = 'full'
         AND s.show_date = $3::date
       GROUP BY m.movie_key`,
      [dataSource, cityKey, targetDate]
    );
    const map = new Map();
    for (const r of res.rows) {
      if (r.city_min_paise !== null) {
        map.set(r.movie_key, {
          lowestTotalInr: fromPaise(r.city_min_paise),
          cityKey,
          inSelectedCity: true,
        });
      } else if (r.global_min_paise !== null) {
        map.set(r.movie_key, {
          lowestTotalInr: fromPaise(r.global_min_paise),
          cityKey,
          inSelectedCity: false,
        });
      }
    }
    return map;
  }

  return {
    dataSource,

    async getCities() {
      const citiesRes = await pool.query(
        `SELECT c.*,
                COUNT(DISTINCT cin.id) FILTER (WHERE cin.is_active = TRUE) AS venue_count
         FROM cities c
         LEFT JOIN cinemas cin ON cin.city_id = c.id AND cin.data_source = c.data_source
         WHERE c.data_source = $1 AND c.is_active = TRUE
         GROUP BY c.id
         ORDER BY c.name ASC`,
        [dataSource]
      );
      const locsRes = await pool.query(
        `SELECT city_id, name, lat, lng, is_popular
         FROM localities
         WHERE data_source = $1
         ORDER BY name ASC`,
        [dataSource]
      );
      const locsByCity = new Map();
      for (const l of locsRes.rows) {
        if (!locsByCity.has(l.city_id)) locsByCity.set(l.city_id, []);
        locsByCity.get(l.city_id).push(l);
      }

      return citiesRes.rows.map((row) => {
        const locs = locsByCity.get(row.id) ?? [];
        const count = Number(row.venue_count ?? 0);
        return {
          id: row.city_key,
          name: row.name,
          state: row.state,
          coordinates: { lat: Number(row.lat), lng: Number(row.lng) },
          aliases: row.aliases ?? [],
          popularLocalities: locs.filter((l) => l.is_popular).map((l) => l.name),
          localities: locs.map((l) => ({
            name: l.name,
            coordinates: { lat: Number(l.lat), lng: Number(l.lng) },
          })),
          cinemaCountLabel: row.is_demo ? `${count} demo venues` : `${count} venues`,
          sourceMeta: buildSourceMeta(
            {
              isDemo: row.is_demo,
              providerName: row.provider_name,
              fetchedAt: row.updated_at,
            },
            staleAfterMinutes
          ),
        };
      });
    },

    async getDates() {
      const todayKey = getTodayIstDateKey();
      const res = await pool.query(
        `SELECT DISTINCT show_date
         FROM showtimes
         WHERE data_source = $1 AND is_active = TRUE AND show_date >= $2::date
         ORDER BY show_date ASC
         LIMIT 14`,
        [dataSource, todayKey]
      );
      return res.rows.map((r) => {
        const fmt = formatIsoDate(r.show_date, todayKey);
        return {
          key: fmt.key,
          dayLabel: fmt.dayLabel,
          dateNum: fmt.dateNum,
          monthLabel: fmt.monthLabel,
        };
      });
    },

    async getMovies(options = {}) {
      const [moviesRes, availMap, lowestMap] = await Promise.all([
        pool.query(
          `SELECT m.*, pr.attribution_text, pr.attribution_url
           FROM movies m
           LEFT JOIN provider_registry pr
             ON pr.provider_name = m.provider_name AND pr.data_source = m.data_source
           WHERE m.data_source = $1
           ORDER BY m.is_featured DESC, m.release_date DESC, m.title ASC`,
          [dataSource]
        ),
        getAvailabilityMap(),
        options.cityId ? getLowestTotalsByMovie(options.cityId, options.dateKey) : Promise.resolve(new Map()),
      ]);

      return moviesRes.rows.map((row) =>
        mapMovieRow(
          row,
          availMap.get(row.movie_key) ?? [],
          lowestMap.get(row.movie_key),
          staleAfterMinutes
        )
      );
    },

    async getMovieBySlug(slug, options = {}) {
      const res = await pool.query(
        `SELECT m.*, pr.attribution_text, pr.attribution_url
         FROM movies m
         LEFT JOIN provider_registry pr
           ON pr.provider_name = m.provider_name AND pr.data_source = m.data_source
         WHERE m.slug = $1 AND m.data_source = $2
         LIMIT 1`,
        [slug, dataSource]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      const [availMap, lowestMap] = await Promise.all([
        getAvailabilityMap(),
        options.cityId ? getLowestTotalsByMovie(options.cityId, options.dateKey) : Promise.resolve(new Map()),
      ]);
      return mapMovieRow(
        row,
        availMap.get(row.movie_key) ?? [],
        lowestMap.get(row.movie_key),
        staleAfterMinutes
      );
    },

    async getCinemasByCity({ cityId, locality, coordinates, originLabel }) {
      const resolved = await resolveOrigin(cityId, locality, coordinates);
      if (!resolved) return [];
      const todayKey = getTodayIstDateKey();

      const res = await pool.query(
        `SELECT cin.id, cin.cinema_key, cin.city_id, cin.locality_id,
                COALESCE(cpp.name, cin.name) AS name,
                COALESCE(cpp.brand, cin.brand) AS brand,
                cin.is_brand_verified,
                COALESCE(cpp.area, cin.area) AS area,
                COALESCE(cpp.address, cin.address) AS address,
                cin.lat, cin.lng,
                CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.formats, 1) > 0
                     THEN cpp.formats ELSE cin.formats END AS formats,
                CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.amenities, 1) > 0
                     THEN cpp.amenities ELSE cin.amenities END AS amenities,
                cin.rating,
                COALESCE(NULLIF(cpp.base_fee_note, ''), cin.base_fee_note) AS base_fee_note,
                cin.avg_convenience_fee_paise,
                COALESCE(cpp.screen_count, cin.screen_count) AS screen_count,
                COALESCE(cpp.official_booking_url, cin.official_booking_url) AS official_booking_url,
                cin.is_active, cin.data_source, cin.is_demo,
                COALESCE(cpp.source_type, cin.source_type) AS source_type,
                cin.provider_name,
                GREATEST(cin.last_synced_at, cpp.approved_at) AS last_synced_at,
                GREATEST(cin.updated_at, cpp.updated_at) AS updated_at,
                c.city_key,
                MIN(s.final_payable_paise) AS min_final_paise
         FROM cinemas cin
         JOIN cities c ON c.id = cin.city_id AND c.data_source = cin.data_source
         LEFT JOIN cinema_partner_profiles cpp
           ON cpp.cinema_id = cin.id AND cpp.city_id = cin.city_id AND cpp.data_source = cin.data_source
         LEFT JOIN showtimes s
           ON s.cinema_id = cin.id
          AND s.city_id = cin.city_id
          AND s.data_source = cin.data_source
          AND s.is_active = TRUE
          AND s.show_date = $3::date
         WHERE c.city_key = $1 AND cin.data_source = $2 AND cin.is_active = TRUE
         GROUP BY cin.id, cpp.cinema_id, c.city_key`,
        [cityId, dataSource, todayKey]
      );

      const finalOriginLabel = originLabel ?? resolved.label;
      const hasLocality = Boolean(locality && locality !== 'All areas');

      return res.rows
        .map((row) =>
          mapCinemaRow(
            row,
            resolved.coords,
            finalOriginLabel,
            locality,
            row.min_final_paise,
            staleAfterMinutes
          )
        )
        .sort((a, b) => {
          if (hasLocality && a.isInSelectedLocality !== b.isInSelectedLocality) {
            return a.isInSelectedLocality ? -1 : 1;
          }
          return a.distanceKm - b.distanceKm;
        });
    },

    async getCinemaById(cinemaKey, origin) {
      const todayKey = getTodayIstDateKey();
      const res = await pool.query(
        `SELECT cin.id, cin.cinema_key, cin.city_id, cin.locality_id,
                COALESCE(cpp.name, cin.name) AS name,
                COALESCE(cpp.brand, cin.brand) AS brand,
                cin.is_brand_verified,
                COALESCE(cpp.area, cin.area) AS area,
                COALESCE(cpp.address, cin.address) AS address,
                cin.lat, cin.lng,
                CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.formats, 1) > 0
                     THEN cpp.formats ELSE cin.formats END AS formats,
                CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.amenities, 1) > 0
                     THEN cpp.amenities ELSE cin.amenities END AS amenities,
                cin.rating,
                COALESCE(NULLIF(cpp.base_fee_note, ''), cin.base_fee_note) AS base_fee_note,
                cin.avg_convenience_fee_paise,
                COALESCE(cpp.screen_count, cin.screen_count) AS screen_count,
                COALESCE(cpp.official_booking_url, cin.official_booking_url) AS official_booking_url,
                cin.is_active, cin.data_source, cin.is_demo,
                COALESCE(cpp.source_type, cin.source_type) AS source_type,
                cin.provider_name,
                GREATEST(cin.last_synced_at, cpp.approved_at) AS last_synced_at,
                GREATEST(cin.updated_at, cpp.updated_at) AS updated_at,
                c.city_key, c.lat AS city_lat, c.lng AS city_lng, c.name AS city_name,
                MIN(s.final_payable_paise) AS min_final_paise
         FROM cinemas cin
         JOIN cities c ON c.id = cin.city_id AND c.data_source = cin.data_source
         LEFT JOIN cinema_partner_profiles cpp
           ON cpp.cinema_id = cin.id AND cpp.city_id = cin.city_id AND cpp.data_source = cin.data_source
         LEFT JOIN showtimes s
           ON s.cinema_id = cin.id
          AND s.city_id = cin.city_id
          AND s.data_source = cin.data_source
          AND s.is_active = TRUE
          AND s.show_date = $3::date
         WHERE cin.cinema_key = $1 AND cin.data_source = $2 AND cin.is_active = TRUE
         GROUP BY cin.id, cpp.cinema_id, c.city_key, c.lat, c.lng, c.name
         LIMIT 1`,
        [cinemaKey, dataSource, todayKey]
      );
      const row = res.rows[0];
      if (!row) return undefined;
      const coords =
        origin?.coordinates ?? { lat: Number(row.city_lat), lng: Number(row.city_lng) };
      const label = origin?.originLabel ?? `${row.city_name} center`;
      return mapCinemaRow(row, coords, label, undefined, row.min_final_paise, staleAfterMinutes);
    },

    async getShowtimeOffers({ movieId, cityId, dateKey, language, locality, coordinates, originLabel }) {
      const resolved = await resolveOrigin(cityId, locality, coordinates);
      if (!resolved) return [];

      const params = [movieId, cityId, dateKey, dataSource];
      let langClause = '';
      if (language) {
        params.push(language);
        langClause = `AND s.language = $${params.length}`;
      }

      const res = await pool.query(
        `SELECT s.*, m.movie_key, cin.cinema_key, cin.name AS cinema_name,
                cin.area AS cinema_area, cin.lat AS cinema_lat, cin.lng AS cinema_lng,
                c.city_key,
                pr.attribution_text, pr.attribution_url
         FROM showtimes s
         JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
         JOIN cinemas cin ON cin.id = s.cinema_id AND cin.city_id = s.city_id AND cin.data_source = s.data_source
         JOIN cities c ON c.id = s.city_id AND c.data_source = s.data_source
         LEFT JOIN provider_registry pr ON pr.provider_name = s.provider_name AND pr.data_source = s.data_source
         WHERE m.movie_key = $1
           AND c.city_key = $2
           AND s.show_date = $3::date
           AND s.data_source = $4
           AND s.is_active = TRUE
           AND s.schedule_status = 'scheduled'
           ${langClause}
         ORDER BY cin.cinema_key, s.provider_name, s.language, s.starts_at ASC`,
        params
      );

      const hasLocality = Boolean(locality && locality !== 'All areas');
      const finalOriginLabel = originLabel ?? resolved.label;
      const grouped = new Map();

      for (const row of res.rows) {
        // Keep offers separated per provider so users can compare channels honestly
        const offerId =
          dataSource === 'demo'
            ? `${row.movie_key}-${row.cinema_key}-${dateKey}-${row.language}`
            : `${row.provider_name}-${row.movie_key}-${row.cinema_key}-${dateKey}-${row.language}`;
        if (!grouped.has(offerId)) {
          const distanceKm = haversineKm(resolved.coords, {
            lat: Number(row.cinema_lat),
            lng: Number(row.cinema_lng),
          });
          grouped.set(offerId, {
            id: offerId,
            movieId: row.movie_key,
            cinemaId: row.cinema_key,
            cityId: row.city_key,
            dateKey,
            language: row.language,
            cinemaName: row.cinema_name,
            cinemaArea: row.cinema_area,
            distanceKm,
            distanceOriginLabel: finalOriginLabel,
            isInSelectedLocality: hasLocality
              ? String(row.cinema_area).toLowerCase() === locality.toLowerCase()
              : false,
            showtimes: [],
            lowestFinalInr: null,
            providerName: row.provider_name,
            pricingCompleteness: row.pricing_completeness ?? 'full',
            isDemo: Boolean(row.is_demo),
            sourceMeta: buildSourceMeta(
              {
                isDemo: row.is_demo,
                sourceType: row.source_type,
                providerName: row.provider_name,
                fetchedAt: row.fetched_at,
                attributionText: row.attribution_text,
                attributionUrl: row.attribution_url,
                pricingCompleteness: row.pricing_completeness ?? 'full',
              },
              staleAfterMinutes
            ),
          });
        }
        const slot = mapShowtimeSlot(row);
        const offer = grouped.get(offerId);
        offer.showtimes.push(slot);
        if (
          slot.finalPayableInr !== null &&
          (offer.lowestFinalInr === null || slot.finalPayableInr < offer.lowestFinalInr)
        ) {
          offer.lowestFinalInr = slot.finalPayableInr;
        }
      }

      return [...grouped.values()];
    },

    async getShowtimesByCity({ cityId, dateKey, locality, coordinates, originLabel }) {
      const resolved = await resolveOrigin(cityId, locality, coordinates);
      if (!resolved) return {};
      const todayKey = getTodayIstDateKey();
      const dateFmt = formatIsoDate(dateKey, todayKey);
      const finalOriginLabel = originLabel ?? resolved.label;

      const [availMap, res] = await Promise.all([
        getAvailabilityMap(),
        pool.query(
          `SELECT s.*,
                  m.movie_key, m.slug, m.title, m.tagline, m.synopsis, m.genres,
                  m.languages, m.primary_language, m.formats AS movie_formats,
                  m.rating AS movie_rating, m.certification, m.duration_minutes,
                  m.release_date, m.release_status, m.poster_url, m.backdrop_url,
                  m.poster_theme, m.hero_layout, m.director, m.cast_names,
                  m.is_featured, m.is_trending, m.seed_base_price_paise,
                  m.accent_color, m.last_synced_at AS movie_synced_at,
                  cin.cinema_key, cin.name AS cinema_name, cin.brand, cin.is_brand_verified,
                  cin.area AS cinema_area, cin.address AS cinema_address,
                  cin.lat AS cinema_lat, cin.lng AS cinema_lng,
                  cin.formats AS cinema_formats, cin.amenities, cin.rating AS cinema_rating,
                  cin.base_fee_note, cin.avg_convenience_fee_paise, cin.screen_count,
                  cin.last_synced_at AS cinema_synced_at,
                  c.city_key, c.name AS city_name,
                  pr.attribution_text, pr.attribution_url
           FROM showtimes s
           JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
           JOIN cinemas cin ON cin.id = s.cinema_id AND cin.city_id = s.city_id AND cin.data_source = s.data_source
           JOIN cities c ON c.id = s.city_id AND c.data_source = s.data_source
           LEFT JOIN provider_registry pr ON pr.provider_name = s.provider_name AND pr.data_source = s.data_source
           WHERE c.city_key = $1
             AND s.show_date = $2::date
             AND s.data_source = $3
             AND s.is_active = TRUE
             AND s.schedule_status = 'scheduled'
           ORDER BY cin.cinema_key, s.starts_at ASC, s.provider_name ASC`,
          [cityId, dateKey, dataSource]
        ),
      ]);

      const result = {};
      for (const row of res.rows) {
        if (!result[row.cinema_key]) result[row.cinema_key] = [];
        const slot = mapShowtimeSlot(row);
        const movie = mapMovieRow(
          {
            ...row,
            formats: row.movie_formats,
            rating: row.movie_rating,
            last_synced_at: row.movie_synced_at,
          },
          availMap.get(row.movie_key) ?? [],
          undefined,
          staleAfterMinutes
        );
        const cinema = mapCinemaRow(
          {
            ...row,
            name: row.cinema_name,
            area: row.cinema_area,
            address: row.cinema_address,
            lat: row.cinema_lat,
            lng: row.cinema_lng,
            formats: row.cinema_formats,
            rating: row.cinema_rating,
            last_synced_at: row.cinema_synced_at,
          },
          resolved.coords,
          finalOriginLabel,
          locality,
          row.final_payable_paise,
          staleAfterMinutes
        );
        result[row.cinema_key].push({
          key:
            dataSource === 'demo'
              ? `${row.movie_key}-${row.cinema_key}-${dateKey}-${row.language}:${slot.id}`
              : `${row.provider_name}-${row.movie_key}-${row.cinema_key}-${dateKey}-${row.language}:${slot.id}`,
          movie,
          cinema,
          cityId: row.city_key,
          cityName: row.city_name,
          dateKey: dateFmt.key,
          dateLabel: dateFmt.label,
          language: row.language,
          slot,
          sourceMeta: buildSourceMeta(
            {
              isDemo: row.is_demo,
              sourceType: row.source_type,
              providerName: row.provider_name,
              fetchedAt: row.fetched_at,
              attributionText: row.attribution_text,
              attributionUrl: row.attribution_url,
              pricingCompleteness: row.pricing_completeness ?? 'full',
            },
            staleAfterMinutes
          ),
        });
      }

      return result;
    },

    async getShowtimesForCinema({ cinemaId, dateKey, origin }) {
      const cinema = await this.getCinemaById(cinemaId, origin);
      if (!cinema) return [];
      const map = await this.getShowtimesByCity({
        cityId: cinema.cityId,
        dateKey,
        coordinates: origin?.coordinates,
        originLabel: origin?.originLabel,
      });
      return map[cinemaId] ?? [];
    },

    async getDealsByCity(cityId) {
      // Phase 6C does not fabricate promotional deals/coupons in DB mode.
      // Deal highlights remain derived honestly from demoAdapter in demo mode.
      const todayKey = getTodayIstDateKey();
      const res = await pool.query(
        `SELECT s.base_price_paise, s.convenience_fee_paise, s.tax_paise, s.final_payable_paise,
                s.display_time, s.seat_tier, s.is_demo, s.provider_name, s.fetched_at,
                m.slug AS movie_slug, m.title AS movie_title, m.poster_url,
                cin.name AS cinema_name
         FROM showtimes s
         JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
         JOIN cinemas cin ON cin.id = s.cinema_id AND cin.city_id = s.city_id AND cin.data_source = s.data_source
         JOIN cities c ON c.id = s.city_id AND c.data_source = s.data_source
         WHERE c.city_key = $1
           AND s.show_date = $2::date
           AND s.data_source = $3
           AND s.is_active = TRUE
           AND s.schedule_status = 'scheduled'
           AND s.pricing_completeness = 'full'
           AND s.final_payable_paise IS NOT NULL
         ORDER BY s.final_payable_paise ASC
         LIMIT 3`,
        [cityId, todayKey, dataSource]
      );
      return res.rows.map((row, idx) => {
        const finalInr = fromPaise(row.final_payable_paise);
        return {
          id: `db-lowest-${cityId}-${idx}`,
          title: `Lowest Listed Total #${idx + 1}`,
          subtitle: `${row.display_time} · ${row.seat_tier} at ${row.cinema_name}`,
          tag: row.is_demo ? 'Demo DB Row' : 'Provider Data',
          movieSlug: row.movie_slug,
          movieTitle: row.movie_title,
          posterUrl: row.poster_url ?? '/images/poster-kaveri-gold.jpg',
          cinemaName: row.cinema_name,
          cityId,
          timeWindow: `${row.display_time} · ${row.seat_tier}`,
          referenceTotalInr: finalInr,
          basePriceInr: fromPaise(row.base_price_paise),
          convenienceFeeInr: fromPaise(row.convenience_fee_paise),
          taxesInr: fromPaise(row.tax_paise),
          finalPayableInr: finalInr,
          savingsInr: 0,
          note: row.is_demo
            ? 'Illustrative demo row served from PostgreSQL. No live offers or coupons.'
            : 'Read directly from configured provider dataset.',
          isDemo: Boolean(row.is_demo),
          sourceMeta: buildSourceMeta(
            { isDemo: row.is_demo, providerName: row.provider_name, fetchedAt: row.fetched_at },
            staleAfterMinutes
          ),
        };
      });
    },

    async getFreshnessSummary() {
      const res = await pool.query(
        `SELECT provider_name, display_name, is_enabled, last_attempt_at,
                last_success_at, consecutive_failures, backoff_until, ttl_minutes
         FROM provider_registry
         WHERE data_source = $1
         ORDER BY provider_name ASC`,
        [dataSource]
      );
      return res.rows.map((row) => ({
        providerName: row.provider_name,
        displayName: row.display_name,
        isEnabled: Boolean(row.is_enabled),
        lastAttemptAt: row.last_attempt_at ? new Date(row.last_attempt_at).toISOString() : null,
        lastSuccessAt: row.last_success_at ? new Date(row.last_success_at).toISOString() : null,
        consecutiveFailures: Number(row.consecutive_failures ?? 0),
        backoffUntil: row.backoff_until ? new Date(row.backoff_until).toISOString() : null,
        isStale:
          !row.last_success_at ||
          Date.now() - new Date(row.last_success_at).getTime() > Number(row.ttl_minutes ?? 60) * 60 * 1000,
      }));
    },

    async search(query, cityId, options = {}) {
      const q = String(query ?? '').trim();
      const pattern = `%${q}%`;
      const [allMovies, cityCinemas] = await Promise.all([
        this.getMovies({ cityId }),
        this.getCinemasByCity({
          cityId,
          locality: options.locality,
          coordinates: options.coordinates,
          originLabel: options.originLabel,
        }),
      ]);

      if (!q) {
        return { movies: allMovies.slice(0, 4), cinemas: cityCinemas.slice(0, 4) };
      }

      const lower = q.toLowerCase();
      const moviesRes = await pool.query(
        `SELECT movie_key FROM movies
         WHERE data_source = $1
           AND (lower(title) LIKE lower($2) OR $3 = ANY(SELECT lower(g) FROM unnest(genres) g)
                OR $3 = ANY(SELECT lower(l) FROM unnest(languages) l)
                OR $3 = ANY(SELECT lower(f) FROM unnest(formats) f))
         LIMIT 8`,
        [dataSource, pattern, lower]
      );
      const matchedMovieKeys = new Set(moviesRes.rows.map((r) => r.movie_key));
      const movies = allMovies.filter((m) => matchedMovieKeys.has(m.id));
      const cinemas = cityCinemas.filter(
        (c) =>
          c.name.toLowerCase().includes(lower) ||
          c.area.toLowerCase().includes(lower) ||
          c.formats.some((f) => f.toLowerCase().includes(lower))
      );

      return { movies, cinemas };
    },
  };
}
