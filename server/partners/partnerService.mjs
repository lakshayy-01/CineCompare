import {
  AVAILABILITY_VALUES,
  CANONICAL_FORMATS,
  sanitizeBookingUrl,
  SEAT_TIERS,
  SHOWTIME_PERIODS,
} from '../sync/contracts.mjs';
import {
  derivePeriodFromIstHour,
  isValidIsoDateKey,
  normalizeFormat,
  normalizePricing,
  toSlug,
} from '../sync/normalizer.mjs';

export const PARTNER_PROVIDER_NAME = 'cinema-partner';
export const PARTNER_SOURCE_TYPE = 'partner';
export const SLOT_KEY_RE = /^[a-z0-9][a-z0-9_-]{2,179}$/i;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISPLAY_TIME_12H_RE = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i;
const DISPLAY_TIME_24H_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Formats a PostgreSQL DATE value (returned by node-pg as a local-midnight Date
 * object, or already as a YYYY-MM-DD string) without shifting calendar days across
 * timezones such as UTC vs Asia/Kolkata (IST).
 */
export function formatPgDateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

export class PartnerError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'PartnerError';
    this.code = code;
    this.status = status;
  }
}

function cleanOptionalText(raw, fieldName, maxLen) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new PartnerError('INVALID_FIELD', 400, `${fieldName} must be a string or null.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new PartnerError('INVALID_FIELD', 400, `${fieldName} must not exceed ${maxLen} characters.`);
  }
  return trimmed;
}

function cleanRequiredText(raw, fieldName, maxLen) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new PartnerError('INVALID_FIELD', 400, `${fieldName} is required.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new PartnerError('INVALID_FIELD', 400, `${fieldName} must not exceed ${maxLen} characters.`);
  }
  return trimmed;
}

/**
 * Parses a show date (YYYY-MM-DD) + time (12h "07:30 PM" or 24h "19:30") in Asia/Kolkata (IST)
 * into a canonical UTC ISO timestamp, display string ("07:30 PM"), and IST hour (0-23).
 */
export function parseIstDateTime(showDate, rawTime) {
  if (!isValidIsoDateKey(showDate)) {
    throw new PartnerError('INVALID_DATE', 400, 'showDate must be a valid YYYY-MM-DD calendar date.');
  }
  if (typeof rawTime !== 'string' || !rawTime.trim()) {
    throw new PartnerError('INVALID_TIME', 400, 'displayTime is required (e.g. "07:30 PM" or "19:30").');
  }
  const trimmed = rawTime.trim();
  let hour24;
  let minute;

  const m12 = trimmed.match(DISPLAY_TIME_12H_RE);
  const m24 = trimmed.match(DISPLAY_TIME_24H_RE);
  if (m12) {
    let h = Number(m12[1]);
    minute = Number(m12[2]);
    const meridiem = m12[3].toUpperCase();
    if (meridiem === 'AM') {
      hour24 = h === 12 ? 0 : h;
    } else {
      hour24 = h === 12 ? 12 : h + 12;
    }
  } else if (m24) {
    hour24 = Number(m24[1]);
    minute = Number(m24[2]);
  } else {
    throw new PartnerError(
      'INVALID_TIME',
      400,
      'displayTime must match "HH:MM AM/PM" or 24-hour "HH:MM".'
    );
  }

  const hh = String(hour24).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const istIso = `${showDate}T${hh}:${mm}:00+05:30`;
  const parsed = new Date(istIso);
  if (Number.isNaN(parsed.getTime())) {
    throw new PartnerError('INVALID_TIME', 400, 'Unable to parse showDate and displayTime in IST.');
  }

  const displayMeridiem = hour24 >= 12 ? 'PM' : 'AM';
  const displayHour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const displayTime = `${String(displayHour).padStart(2, '0')}:${mm} ${displayMeridiem}`;

  return {
    startsAt: parsed.toISOString(),
    displayTime,
    hour24,
  };
}

function validateStrictOptionalHttpsUrl(raw, fieldName) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new PartnerError('INVALID_URL', 400, `${fieldName} must be an HTTPS URL string or null.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const safe = sanitizeBookingUrl(trimmed);
  if (!safe) {
    throw new PartnerError('INVALID_URL', 400, `${fieldName} must be a valid https:// URL.`);
  }
  return safe;
}

function normalizeFormatsArray(rawFormats) {
  if (rawFormats === undefined || rawFormats === null) return [];
  if (!Array.isArray(rawFormats)) {
    throw new PartnerError('INVALID_FORMATS', 400, 'formats must be an array of format labels.');
  }
  if (rawFormats.length > 20) {
    throw new PartnerError('INVALID_FORMATS', 400, 'formats must not exceed 20 entries.');
  }
  const out = [];
  const seen = new Set();
  for (const item of rawFormats) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const fmt = normalizeFormat(item.trim()).format;
    if (CANONICAL_FORMATS.has(fmt) && !seen.has(fmt)) {
      seen.add(fmt);
      out.push(fmt);
    }
  }
  return out;
}

function normalizeAmenitiesArray(rawAmenities) {
  if (rawAmenities === undefined || rawAmenities === null) return [];
  if (!Array.isArray(rawAmenities)) {
    throw new PartnerError('INVALID_AMENITIES', 400, 'amenities must be an array of strings.');
  }
  if (rawAmenities.length > 25) {
    throw new PartnerError('INVALID_AMENITIES', 400, 'amenities must not exceed 25 entries.');
  }
  const out = [];
  const seen = new Set();
  for (const item of rawAmenities) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean) continue;
    if (clean.length > 60) {
      throw new PartnerError('INVALID_AMENITIES', 400, 'Each amenity must not exceed 60 characters.');
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function validateCinemaProfilePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PartnerError('INVALID_PAYLOAD', 400, 'Profile payload must be a JSON object.');
  }

  const name = cleanRequiredText(raw.name, 'name', 120);
  const area = cleanRequiredText(raw.area, 'area', 80);
  const brand = cleanOptionalText(raw.brand, 'brand', 80);
  const address = cleanOptionalText(raw.address, 'address', 240);
  const baseFeeNote = cleanOptionalText(raw.baseFeeNote, 'baseFeeNote', 200) ?? '';
  const formats = normalizeFormatsArray(raw.formats);
  const amenities = normalizeAmenitiesArray(raw.amenities);
  const officialBookingUrl = validateStrictOptionalHttpsUrl(
    raw.officialBookingUrl,
    'officialBookingUrl'
  );

  let screenCount = null;
  if (raw.screenCount !== undefined && raw.screenCount !== null && raw.screenCount !== '') {
    const num = Number(raw.screenCount);
    if (!Number.isSafeInteger(num) || num < 1 || num > 50) {
      throw new PartnerError(
        'INVALID_SCREEN_COUNT',
        400,
        'screenCount must be a positive integer between 1 and 50, or null.'
      );
    }
    screenCount = num;
  }

  return {
    name,
    brand,
    area,
    address,
    formats,
    amenities,
    screenCount,
    baseFeeNote,
    officialBookingUrl,
  };
}

/**
 * Validates a partner showtime submission honestly:
 * - Reuses `normalizeFormat()` so 3D, 3D IMAX, ScreenX, Onyx, ICE stay intact and rawFormat is preserved.
 * - Reuses `normalizePricing()` so missing fee/tax/final remain strictly NULL — NEVER applies demo GST.
 * - Missing availability defaults strictly to `'unknown'` (never fabricates `'available'`).
 * - Rejects non-HTTPS booking URLs.
 */
export function validateShowtimeSubmissionPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PartnerError('INVALID_PAYLOAD', 400, 'Showtime payload must be a JSON object.');
  }

  const movieId = typeof raw.movieId === 'string' ? raw.movieId.trim() : '';
  if (!UUID_RE.test(movieId)) {
    throw new PartnerError('INVALID_MOVIE_ID', 400, 'movieId must be a valid provider movie UUID.');
  }

  const showDate = typeof raw.showDate === 'string' ? raw.showDate.trim() : '';
  const timeInfo = parseIstDateTime(showDate, raw.displayTime);

  const period =
    raw.period && SHOWTIME_PERIODS.has(raw.period)
      ? raw.period
      : derivePeriodFromIstHour(timeInfo.hour24);

  const language = cleanRequiredText(raw.language, 'language', 40);

  const formatInput = typeof raw.format === 'string' && raw.format.trim() ? raw.format.trim() : '';
  if (!formatInput) {
    throw new PartnerError('INVALID_FORMAT', 400, 'format is required.');
  }
  if (formatInput.length > 60) {
    throw new PartnerError('INVALID_FORMAT', 400, 'format must not exceed 60 characters.');
  }
  const normalizedFmt = normalizeFormat(formatInput);

  const screenLabel = cleanOptionalText(raw.screenLabel, 'screenLabel', 60);

  const seatTier = typeof raw.seatTier === 'string' ? raw.seatTier.trim() : '';
  if (!SEAT_TIERS.has(seatTier)) {
    throw new PartnerError(
      'INVALID_SEAT_TIER',
      400,
      `seatTier must be one of: ${[...SEAT_TIERS].join(', ')}.`
    );
  }

  // STRICT HONESTY: Default missing availability to 'unknown', never 'available'.
  let availability = 'unknown';
  if (raw.availability !== undefined && raw.availability !== null && String(raw.availability).trim() !== '') {
    const candidate = String(raw.availability).trim();
    if (!AVAILABILITY_VALUES.has(candidate)) {
      throw new PartnerError(
        'INVALID_AVAILABILITY',
        400,
        `availability must be one of: ${[...AVAILABILITY_VALUES].join(', ')}.`
      );
    }
    availability = candidate;
  }

  const seatsNote = cleanOptionalText(raw.seatsNote, 'seatsNote', 160) ?? '';
  const bookingUrl = validateStrictOptionalHttpsUrl(raw.bookingUrl, 'bookingUrl');

  const scheduleStatus =
    raw.scheduleStatus === undefined || raw.scheduleStatus === null || raw.scheduleStatus === ''
      ? 'scheduled'
      : String(raw.scheduleStatus).trim();
  if (scheduleStatus !== 'scheduled' && scheduleStatus !== 'cancelled') {
    throw new PartnerError(
      'INVALID_SCHEDULE_STATUS',
      400,
      'scheduleStatus must be "scheduled" or "cancelled".'
    );
  }

  let normalizedPricing;
  try {
    normalizedPricing = normalizePricing(raw.pricing ?? null);
  } catch (err) {
    throw new PartnerError('INVALID_PRICING', 400, err instanceof Error ? err.message : 'Invalid pricing.');
  }

  const feeSourceNote = cleanOptionalText(
    raw.feeSourceNote ?? normalizedPricing.feeSourceNote,
    'feeSourceNote',
    200
  );

  return {
    movieId,
    showDate,
    startsAt: timeInfo.startsAt,
    displayTime: timeInfo.displayTime,
    period,
    language,
    format: normalizedFmt.format,
    rawFormat: normalizedFmt.rawFormat,
    screenLabel,
    seatTier,
    availability,
    seatsNote,
    bookingUrl,
    scheduleStatus,
    pricing: {
      pricingCompleteness: normalizedPricing.pricingCompleteness,
      currency: normalizedPricing.currency,
      basePricePaise: normalizedPricing.basePricePaise,
      convenienceFeePaise: normalizedPricing.convenienceFeePaise,
      taxPaise: normalizedPricing.taxPaise,
      finalPayablePaise: normalizedPricing.finalPayablePaise,
      feeSourceNote,
    },
  };
}

function buildCinemaSnapshot(row) {
  if (!row) return null;
  return {
    name: row.name,
    brand: row.brand ?? null,
    area: row.area,
    address: row.address ?? null,
    formats: row.formats ?? [],
    amenities: row.amenities ?? [],
    screenCount:
      row.screen_count !== null && row.screen_count !== undefined ? Number(row.screen_count) : null,
    baseFeeNote: row.base_fee_note ?? '',
    officialBookingUrl: row.official_booking_url ?? null,
    sourceType: row.source_type ?? 'external_provider',
    providerName: row.provider_name ?? null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export function buildShowtimeSnapshot(row) {
  if (!row) return null;
  return {
    slotKey: row.slot_key,
    movieId: row.movie_id,
    movieTitle: row.movie_title ?? null,
    showDate: formatPgDateOnly(row.show_date),
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    displayTime: row.display_time,
    period: row.period,
    language: row.language,
    format: row.format,
    rawFormat: row.raw_format ?? null,
    screenLabel: row.screen_label ?? null,
    seatTier: row.seat_tier,
    availability: row.availability,
    seatsNote: row.seats_note ?? '',
    bookingUrl: row.booking_url ?? null,
    scheduleStatus: row.schedule_status,
    sourceType: row.source_type ?? 'external_provider',
    providerName: row.provider_name ?? null,
    pricing: {
      pricingCompleteness: row.pricing_completeness ?? 'none',
      currency: row.currency ?? 'INR',
      basePricePaise:
        row.base_price_paise !== null && row.base_price_paise !== undefined
          ? Number(row.base_price_paise)
          : null,
      convenienceFeePaise:
        row.convenience_fee_paise !== null && row.convenience_fee_paise !== undefined
          ? Number(row.convenience_fee_paise)
          : null,
      taxPaise:
        row.tax_paise !== null && row.tax_paise !== undefined ? Number(row.tax_paise) : null,
      finalPayablePaise:
        row.final_payable_paise !== null && row.final_payable_paise !== undefined
          ? Number(row.final_payable_paise)
          : null,
      feeSourceNote: row.fee_source_note ?? null,
    },
    fetchedAt: row.fetched_at ? new Date(row.fetched_at).toISOString() : null,
  };
}

export function derivePartnerSlotKey(cinemaKey, payload) {
  const timeToken = toSlug(payload.displayTime);
  const langToken = toSlug(payload.language);
  const fmtToken = toSlug(payload.format);
  const tierToken = toSlug(payload.seatTier);
  const movieShort = payload.movieId.slice(0, 8).toLowerCase();
  return `partner-${toSlug(cinemaKey)}-${payload.showDate}-${movieShort}-${timeToken}-${langToken}-${fmtToken}-${tierToken}`.slice(
    0,
    180
  );
}

/**
 * Server-side service for CineCompare Phase 2: Cinema Partner Dashboard.
 *
 * Security & Integrity Guarantees:
 * - Every partner operation enforces active assignment in `cinema_partner_assignments`.
 * - Partners can never access/modify unassigned cinemas or approve their own submissions.
 * - Staging-only writes on submit; only reviewer/admin approval publishes to `cinemas`/`showtimes`.
 * - Partner-published records are strictly tagged `data_source='provider'`, `is_demo=FALSE`,
 *   `source_type='partner'`, `provider_name='cinema-partner'` — isolated from both demo and
 *   external provider rows.
 * - Never applies demo GST or fabricates missing prices or seat availability.
 */
export function createPartnerService({ pool, authService, auditLog = null } = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL pool with query() is required for partnerService.');
  }

  async function withTransaction(fn) {
    if (typeof pool.connect !== 'function') {
      return fn(pool);
    }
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
        // Ignore rollback failure while rethrowing original error
      }
      throw err;
    } finally {
      if (typeof client.release === 'function') client.release();
    }
  }

  async function recordAudit(event, client = null) {
    if (!auditLog || typeof auditLog.recordEvent !== 'function') return;
    await auditLog.recordEvent({ ...event, client });
  }

  async function requireAssignedCinema(runner, userId, cinemaId) {
    if (!UUID_RE.test(String(cinemaId ?? '').trim())) {
      throw new PartnerError('INVALID_CINEMA_ID', 400, 'cinemaId must be a valid UUID.');
    }
    const res = await runner.query(
      `SELECT cin.id, cin.cinema_key, cin.city_id, c.city_key, c.name AS city_name,
              COALESCE(cpp.name, cin.name) AS name,
              COALESCE(cpp.brand, cin.brand) AS brand,
              COALESCE(cpp.area, cin.area) AS area,
              COALESCE(cpp.address, cin.address) AS address,
              CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.formats, 1) > 0
                   THEN cpp.formats ELSE cin.formats END AS formats,
              CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.amenities, 1) > 0
                   THEN cpp.amenities ELSE cin.amenities END AS amenities,
              COALESCE(cpp.screen_count, cin.screen_count) AS screen_count,
              COALESCE(NULLIF(cpp.base_fee_note, ''), cin.base_fee_note) AS base_fee_note,
              COALESCE(cpp.official_booking_url, cin.official_booking_url) AS official_booking_url,
              COALESCE(cpp.source_type, cin.source_type) AS source_type,
              cin.provider_name,
              cin.source_type AS original_source_type,
              cin.is_active,
              GREATEST(cin.updated_at, cpp.updated_at) AS updated_at
         FROM cinema_partner_assignments cpa
         JOIN cinemas cin
           ON cin.id = cpa.cinema_id
          AND cin.city_id = cpa.city_id
          AND cin.data_source = cpa.data_source
         JOIN cities c
           ON c.id = cin.city_id
          AND c.data_source = cin.data_source
         LEFT JOIN cinema_partner_profiles cpp
           ON cpp.cinema_id = cin.id
          AND cpp.city_id = cin.city_id
          AND cpp.data_source = cin.data_source
        WHERE cpa.user_id = $1
          AND cpa.cinema_id = $2
          AND cpa.is_active = TRUE
          AND cpa.data_source = 'provider'
          AND cin.data_source = 'provider'
        LIMIT 1`,
      [userId, cinemaId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new PartnerError('FORBIDDEN_CINEMA', 403, 'You are not assigned to this cinema.');
    }
    return row;
  }

  // --- Partner-facing operations ---

  async function listAssignedCinemas({ user }) {
    const res = await pool.query(
      `SELECT cin.id, cin.cinema_key, cin.city_id, c.city_key, c.name AS city_name,
              COALESCE(cpp.name, cin.name) AS name,
              COALESCE(cpp.brand, cin.brand) AS brand,
              COALESCE(cpp.area, cin.area) AS area,
              COALESCE(cpp.address, cin.address) AS address,
              CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.formats, 1) > 0
                   THEN cpp.formats ELSE cin.formats END AS formats,
              CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.amenities, 1) > 0
                   THEN cpp.amenities ELSE cin.amenities END AS amenities,
              COALESCE(cpp.screen_count, cin.screen_count) AS screen_count,
              COALESCE(NULLIF(cpp.base_fee_note, ''), cin.base_fee_note) AS base_fee_note,
              COALESCE(cpp.official_booking_url, cin.official_booking_url) AS official_booking_url,
              COALESCE(cpp.source_type, cin.source_type) AS source_type,
              cin.provider_name,
              cin.is_active,
              GREATEST(cin.updated_at, cpp.updated_at) AS updated_at,
              (SELECT COUNT(*)::int FROM partner_submissions ps
                WHERE ps.cinema_id = cin.id AND ps.status = 'pending') AS pending_submissions_count
         FROM cinema_partner_assignments cpa
         JOIN cinemas cin
           ON cin.id = cpa.cinema_id
          AND cin.city_id = cpa.city_id
          AND cin.data_source = cpa.data_source
         JOIN cities c
           ON c.id = cin.city_id
          AND c.data_source = cin.data_source
         LEFT JOIN cinema_partner_profiles cpp
           ON cpp.cinema_id = cin.id
          AND cpp.city_id = cin.city_id
          AND cpp.data_source = cin.data_source
        WHERE cpa.user_id = $1
          AND cpa.is_active = TRUE
          AND cpa.data_source = 'provider'
          AND cin.data_source = 'provider'
        ORDER BY c.name ASC, cin.name ASC`,
      [user.id]
    );
    return res.rows.map((row) => ({
      id: row.id,
      cinemaKey: row.cinema_key,
      cityId: row.city_id,
      cityKey: row.city_key,
      cityName: row.city_name,
      name: row.name,
      brand: row.brand ?? null,
      area: row.area,
      address: row.address ?? null,
      formats: row.formats ?? [],
      amenities: row.amenities ?? [],
      screenCount:
        row.screen_count !== null && row.screen_count !== undefined
          ? Number(row.screen_count)
          : null,
      baseFeeNote: row.base_fee_note ?? '',
      officialBookingUrl: row.official_booking_url ?? null,
      sourceType: row.source_type,
      providerName: row.provider_name,
      isActive: Boolean(row.is_active),
      pendingSubmissionsCount: Number(row.pending_submissions_count ?? 0),
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    }));
  }

  async function getAssignedCinemaWorkspace({ user, cinemaId }) {
    const cinemaRow = await requireAssignedCinema(pool, user.id, cinemaId);

    const [showtimesRes, moviesRes, submissionsRes] = await Promise.all([
      pool.query(
        `SELECT s.*, m.title AS movie_title
           FROM showtimes s
           JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
          WHERE s.cinema_id = $1
            AND s.data_source = 'provider'
            AND s.source_type = 'partner'
            AND s.provider_name = $2
          ORDER BY s.show_date ASC, s.starts_at ASC
          LIMIT 200`,
        [cinemaRow.id, PARTNER_PROVIDER_NAME]
      ),
      pool.query(
        `SELECT id, movie_key, slug, title, primary_language, languages, formats, release_date, release_status
           FROM movies
          WHERE data_source = 'provider'
          ORDER BY title ASC
          LIMIT 200`
      ),
      pool.query(
        `SELECT ps.*, u.email AS submitted_by_email, u.display_name AS submitted_by_name,
                rv.email AS reviewed_by_email, rv.display_name AS reviewed_by_name
           FROM partner_submissions ps
           JOIN admin_users u ON u.id = ps.submitted_by_user_id
           LEFT JOIN admin_users rv ON rv.id = ps.reviewed_by_user_id
          WHERE ps.cinema_id = $1
            AND ps.data_source = 'provider'
          ORDER BY ps.created_at DESC
          LIMIT 100`,
        [cinemaRow.id]
      ),
    ]);

    return {
      cinema: {
        id: cinemaRow.id,
        cinemaKey: cinemaRow.cinema_key,
        cityId: cinemaRow.city_id,
        cityKey: cinemaRow.city_key,
        cityName: cinemaRow.city_name,
        ...buildCinemaSnapshot(cinemaRow),
      },
      approvedShowtimes: showtimesRes.rows.map(buildShowtimeSnapshot),
      availableMovies: moviesRes.rows.map((m) => ({
        id: m.id,
        movieKey: m.movie_key,
        slug: m.slug,
        title: m.title,
        primaryLanguage: m.primary_language,
        languages: m.languages ?? [],
        formats: m.formats ?? [],
        releaseDate: formatPgDateOnly(m.release_date),
        releaseStatus: m.release_status,
      })),
      submissions: submissionsRes.rows.map(mapSubmissionRow),
      sourceType: PARTNER_SOURCE_TYPE,
      providerName: PARTNER_PROVIDER_NAME,
      isDemo: false,
    };
  }

  function mapSubmissionRow(row) {
    return {
      id: row.id,
      cinemaId: row.cinema_id,
      cinemaName: row.cinema_name ?? null,
      cityId: row.city_id,
      cityName: row.city_name ?? null,
      area: row.cinema_area ?? null,
      submissionType: row.submission_type,
      targetSlotKey: row.target_slot_key ?? null,
      proposedPayload: row.proposed_payload,
      previousSnapshot: row.previous_snapshot ?? null,
      currentApproved: row.current_approved ?? null,
      status: row.status,
      partnerNote: row.partner_note ?? null,
      reviewNote: row.review_note ?? null,
      submittedByUserId: row.submitted_by_user_id,
      submittedByEmail: row.submitted_by_email ?? null,
      submittedByName: row.submitted_by_name ?? null,
      reviewedByUserId: row.reviewed_by_user_id ?? null,
      reviewedByEmail: row.reviewed_by_email ?? null,
      reviewedByName: row.reviewed_by_name ?? null,
      reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
      publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      sourceType: PARTNER_SOURCE_TYPE,
      providerName: PARTNER_PROVIDER_NAME,
      isDemo: false,
    };
  }

  async function createSubmission({
    user,
    cinemaId,
    submissionType,
    targetSlotKey = null,
    payload,
    partnerNote = null,
    requestIpHash = null,
  }) {
    if (submissionType !== 'cinema_profile' && submissionType !== 'showtime_upsert') {
      throw new PartnerError(
        'INVALID_SUBMISSION_TYPE',
        400,
        'submissionType must be "cinema_profile" or "showtime_upsert".'
      );
    }
    const cleanPartnerNote = cleanOptionalText(partnerNote, 'partnerNote', 500);

    return withTransaction(async (client) => {
      const cinemaRow = await requireAssignedCinema(client, user.id, cinemaId);
      let validatedPayload;
      let previousSnapshot = null;
      let effectiveSlotKey = null;

      if (submissionType === 'cinema_profile') {
        validatedPayload = validateCinemaProfilePayload(payload);
        previousSnapshot = buildCinemaSnapshot(cinemaRow);
      } else {
        validatedPayload = validateShowtimeSubmissionPayload(payload);
        // Ensure movie exists in provider dataset (never allow demo movies!)
        const movieRes = await client.query(
          `SELECT id, title FROM movies WHERE id = $1 AND data_source = 'provider' LIMIT 1`,
          [validatedPayload.movieId]
        );
        if (!movieRes.rows[0]) {
          throw new PartnerError(
            'MOVIE_NOT_FOUND',
            422,
            'Target movie must exist in the provider catalog (demo movies cannot be used).'
          );
        }
        validatedPayload.movieTitle = movieRes.rows[0].title;

        if (targetSlotKey !== null && targetSlotKey !== undefined && String(targetSlotKey).trim() !== '') {
          const candidate = String(targetSlotKey).trim();
          if (!SLOT_KEY_RE.test(candidate)) {
            throw new PartnerError(
              'INVALID_SLOT_KEY',
              400,
              'targetSlotKey must be 3-180 characters using only letters, digits, underscores, or hyphens.'
            );
          }
          effectiveSlotKey = candidate;
        } else {
          effectiveSlotKey = derivePartnerSlotKey(cinemaRow.cinema_key, validatedPayload);
        }

        // Serialize concurrent manual-portal submissions and staging for the same slot key
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtext($1))`,
          [`cinecompare_partner_slot:${effectiveSlotKey.trim().toLowerCase()}`]
        );

        // Reject cross-cinema and case-variant canonical ownership conflicts
        const existingSlotRes = await client.query(
          `SELECT s.*, m.title AS movie_title
             FROM showtimes s
             JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
            WHERE lower(s.slot_key) = lower($1)
              AND s.provider_name = $2
              AND s.data_source = 'provider'
            LIMIT 1`,
          [effectiveSlotKey, PARTNER_PROVIDER_NAME]
        );
        const existingCanonical = existingSlotRes.rows[0] ?? null;
        if (
          existingCanonical &&
          (existingCanonical.cinema_id !== cinemaRow.id ||
            existingCanonical.source_type !== 'partner' ||
            existingCanonical.slot_key !== effectiveSlotKey)
        ) {
          throw new PartnerError(
            'SLOT_OWNERSHIP_CONFLICT',
            409,
            'Target showtime slot key conflicts with an existing canonical slot (different cinema, source, or letter casing).'
          );
        }

        // Reject pending conflicts across ALL cinemas and duplicates for this cinema
        const pendingSlotRes = await client.query(
          `SELECT id, cinema_id
             FROM partner_submissions
            WHERE submission_type = 'showtime_upsert'
              AND lower(COALESCE(target_slot_key, '')) = lower($1)
              AND status = 'pending'
            LIMIT 1`,
          [effectiveSlotKey]
        );
        const existingPending = pendingSlotRes.rows[0] ?? null;
        if (existingPending) {
          if (existingPending.cinema_id !== cinemaRow.id) {
            throw new PartnerError(
              'SLOT_OWNERSHIP_CONFLICT',
              409,
              'A pending submission for this showtime slot key already exists for another cinema.'
            );
          }
          throw new PartnerError(
            'PENDING_SUBMISSION_EXISTS',
            409,
            'A pending submission for this showtime slot already exists for this cinema.'
          );
        }

        previousSnapshot = buildShowtimeSnapshot(existingCanonical);
      }

      let insertRes;
      try {
        insertRes = await client.query(
          `INSERT INTO partner_submissions (
             cinema_id, city_id, data_source, submitted_by_user_id, submission_type,
             target_slot_key, proposed_payload, previous_snapshot, status, partner_note
           )
           VALUES ($1, $2, 'provider', $3, $4, $5, $6::jsonb, $7::jsonb, 'pending', $8)
           RETURNING *`,
          [
            cinemaRow.id,
            cinemaRow.city_id,
            user.id,
            submissionType,
            effectiveSlotKey,
            JSON.stringify(validatedPayload),
            previousSnapshot ? JSON.stringify(previousSnapshot) : null,
            cleanPartnerNote,
          ]
        );
      } catch (err) {
        if (err?.code === '23505') {
          throw new PartnerError(
            'PENDING_SUBMISSION_EXISTS',
            409,
            'A pending submission for this cinema profile or showtime slot already exists.'
          );
        }
        throw err;
      }

      const created = insertRes.rows[0];
      await recordAudit(
        {
          actor: user,
          action: 'partner_submission.created',
          targetType: 'partner_submission',
          targetId: created.id,
          previousState: previousSnapshot,
          newState: {
            cinemaId: cinemaRow.id,
            submissionType,
            targetSlotKey: effectiveSlotKey,
            status: 'pending',
          },
          requestIpHash,
        },
        client
      );

      return mapSubmissionRow({
        ...created,
        cinema_name: cinemaRow.name,
        city_name: cinemaRow.city_name,
        cinema_area: cinemaRow.area,
        submitted_by_email: user.email,
        submitted_by_name: user.displayName,
      });
    });
  }

  async function updatePendingSubmission({
    user,
    submissionId,
    payload,
    partnerNote = null,
    requestIpHash = null,
  }) {
    if (!UUID_RE.test(String(submissionId ?? '').trim())) {
      throw new PartnerError('INVALID_SUBMISSION_ID', 400, 'submissionId must be a valid UUID.');
    }
    const cleanPartnerNote = cleanOptionalText(partnerNote, 'partnerNote', 500);

    return withTransaction(async (client) => {
      const subRes = await client.query(
        `SELECT * FROM partner_submissions WHERE id = $1 LIMIT 1 FOR UPDATE`,
        [submissionId]
      );
      const existing = subRes.rows[0];
      if (!existing) {
        throw new PartnerError('SUBMISSION_NOT_FOUND', 404, 'Partner submission was not found.');
      }

      // Enforce both ownership AND active cinema assignment
      if (existing.submitted_by_user_id !== user.id) {
        throw new PartnerError('FORBIDDEN', 403, 'You can only edit your own submissions.');
      }
      await requireAssignedCinema(client, user.id, existing.cinema_id);

      if (existing.status !== 'pending') {
        throw new PartnerError(
          'ALREADY_REVIEWED',
          409,
          'Only pending submissions can be edited.'
        );
      }

      let validatedPayload;
      if (existing.submission_type === 'cinema_profile') {
        validatedPayload = validateCinemaProfilePayload(payload);
      } else {
        validatedPayload = validateShowtimeSubmissionPayload(payload);
        const movieRes = await client.query(
          `SELECT id, title FROM movies WHERE id = $1 AND data_source = 'provider' LIMIT 1`,
          [validatedPayload.movieId]
        );
        if (!movieRes.rows[0]) {
          throw new PartnerError(
            'MOVIE_NOT_FOUND',
            422,
            'Target movie must exist in the provider catalog.'
          );
        }
        validatedPayload.movieTitle = movieRes.rows[0].title;
      }

      const updRes = await client.query(
        `UPDATE partner_submissions
            SET proposed_payload = $2::jsonb,
                partner_note = $3
          WHERE id = $1
          RETURNING *`,
        [submissionId, JSON.stringify(validatedPayload), cleanPartnerNote]
      );
      const updated = updRes.rows[0];

      await recordAudit(
        {
          actor: user,
          action: 'partner_submission.updated',
          targetType: 'partner_submission',
          targetId: updated.id,
          newState: { cinemaId: updated.cinema_id, submissionType: updated.submission_type },
          requestIpHash,
        },
        client
      );

      return mapSubmissionRow({
        ...updated,
        submitted_by_email: user.email,
        submitted_by_name: user.displayName,
      });
    });
  }

  // --- Admin / Reviewer operations ---

  async function listProviderCinemas() {
    const res = await pool.query(
      `SELECT cin.id, cin.cinema_key, cin.city_id, c.city_key, c.name AS city_name,
              cin.name, cin.area, cin.source_type, cin.provider_name, cin.is_active
         FROM cinemas cin
         JOIN cities c ON c.id = cin.city_id AND c.data_source = cin.data_source
        WHERE cin.data_source = 'provider'
        ORDER BY c.name ASC, cin.name ASC`
    );
    return res.rows.map((r) => ({
      id: r.id,
      cinemaKey: r.cinema_key,
      cityId: r.city_id,
      cityKey: r.city_key,
      cityName: r.city_name,
      name: r.name,
      area: r.area,
      sourceType: r.source_type,
      providerName: r.provider_name,
      isActive: Boolean(r.is_active),
    }));
  }

  async function listPartnerAccounts() {
    const [usersRes, assignRes] = await Promise.all([
      pool.query(
        `SELECT id, email, display_name, role, is_active, last_login_at, created_at, updated_at
           FROM admin_users
          WHERE role = 'cinema_partner'
          ORDER BY created_at DESC`
      ),
      pool.query(
        `SELECT cpa.user_id, cpa.cinema_id, cpa.is_active,
                cin.cinema_key, cin.name AS cinema_name, cin.area, c.name AS city_name
           FROM cinema_partner_assignments cpa
           JOIN cinemas cin ON cin.id = cpa.cinema_id AND cin.data_source = cpa.data_source
           JOIN cities c ON c.id = cin.city_id AND c.data_source = cin.data_source
          WHERE cpa.data_source = 'provider'
          ORDER BY cin.name ASC`
      ),
    ]);

    const byUser = new Map();
    for (const a of assignRes.rows) {
      if (!byUser.has(a.user_id)) byUser.set(a.user_id, []);
      byUser.get(a.user_id).push({
        cinemaId: a.cinema_id,
        cinemaKey: a.cinema_key,
        cinemaName: a.cinema_name,
        area: a.area,
        cityName: a.city_name,
        isActive: Boolean(a.is_active),
      });
    }

    return usersRes.rows.map((u) => ({
      id: u.id,
      email: u.email,
      displayName: u.display_name,
      role: u.role,
      isActive: Boolean(u.is_active),
      lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : null,
      createdAt: u.created_at ? new Date(u.created_at).toISOString() : null,
      assignments: byUser.get(u.id) ?? [],
    }));
  }

  async function createPartnerAccount({
    email,
    displayName,
    password,
    cinemaIds = [],
    actor,
    requestIpHash = null,
  }) {
    if (!authService || typeof authService.createAdminUser !== 'function') {
      throw new PartnerError('AUTH_NOT_CONFIGURED', 501, 'Auth service is not configured.');
    }
    if (!Array.isArray(cinemaIds)) {
      throw new PartnerError('INVALID_ASSIGNMENTS', 400, 'cinemaIds must be an array of UUIDs.');
    }
    const cleanCinemaIds = [...new Set(cinemaIds.map((id) => String(id).trim()).filter(Boolean))];
    for (const cid of cleanCinemaIds) {
      if (!UUID_RE.test(cid)) {
        throw new PartnerError('INVALID_CINEMA_ID', 400, 'Each cinemaId must be a valid UUID.');
      }
    }

    // Validate target cinemas are non-demo provider rows before creating account
    const targetCinemas = [];
    if (cleanCinemaIds.length > 0) {
      const cRes = await pool.query(
        `SELECT id, city_id, name, cinema_key, data_source
           FROM cinemas
          WHERE id = ANY($1::uuid[]) AND data_source = 'provider'`,
        [cleanCinemaIds]
      );
      if (cRes.rows.length !== cleanCinemaIds.length) {
        throw new PartnerError(
          'INVALID_CINEMA_TARGET',
          422,
          'Partners can only be assigned to existing non-demo provider cinemas.'
        );
      }
      targetCinemas.push(...cRes.rows);
    }

    let createdUser;
    try {
      createdUser = await authService.createAdminUser({
        email,
        displayName,
        password,
        role: 'cinema_partner',
        actor,
      });
    } catch (err) {
      if (err?.code === '23505') {
        throw new PartnerError('EMAIL_EXISTS', 409, 'An account with this email already exists.');
      }
      throw new PartnerError(
        'INVALID_PARTNER_ACCOUNT',
        400,
        err instanceof Error ? err.message : 'Unable to create partner account.'
      );
    }

    await recordAudit({
      actor,
      action: 'partner.created',
      targetType: 'admin_user',
      targetId: createdUser.id,
      newState: { email: createdUser.email, role: 'cinema_partner', cinemaIds: cleanCinemaIds },
      requestIpHash,
    });

    const assignments = [];
    for (const c of targetCinemas) {
      await pool.query(
        `INSERT INTO cinema_partner_assignments (user_id, cinema_id, city_id, data_source, is_active, assigned_by_user_id)
         VALUES ($1, $2, $3, 'provider', TRUE, $4)
         ON CONFLICT (user_id, cinema_id)
         DO UPDATE SET is_active = TRUE, assigned_by_user_id = EXCLUDED.assigned_by_user_id`,
        [createdUser.id, c.id, c.city_id, actor.id]
      );
      await recordAudit({
        actor,
        action: 'partner.cinema_assigned',
        targetType: 'cinema_partner_assignment',
        targetId: `${createdUser.id}:${c.id}`,
        newState: { userId: createdUser.id, cinemaId: c.id, cinemaKey: c.cinema_key },
        requestIpHash,
      });
      assignments.push({ cinemaId: c.id, cinemaKey: c.cinema_key, cinemaName: c.name, isActive: true });
    }

    return {
      ...createdUser,
      isActive: true,
      assignments,
    };
  }

  async function updatePartnerAccountStatus({ userId, isActive, actor, requestIpHash = null }) {
    if (!UUID_RE.test(String(userId ?? '').trim())) {
      throw new PartnerError('INVALID_USER_ID', 400, 'userId must be a valid UUID.');
    }
    if (typeof isActive !== 'boolean') {
      throw new PartnerError('INVALID_STATUS', 400, 'isActive must be a boolean.');
    }

    const userRes = await pool.query(
      `SELECT id, email, display_name, role, is_active FROM admin_users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    const target = userRes.rows[0];
    if (!target) {
      throw new PartnerError('USER_NOT_FOUND', 404, 'Partner account was not found.');
    }
    if (target.role !== 'cinema_partner') {
      throw new PartnerError(
        'FORBIDDEN_TARGET_ROLE',
        403,
        'Only cinema_partner accounts can be toggled from this endpoint.'
      );
    }

    await pool.query(
      `UPDATE admin_users SET is_active = $2, updated_at = NOW() WHERE id = $1`,
      [userId, isActive]
    );

    // Immediately revoke active sessions when deactivating a partner account
    let revokedCount = 0;
    if (!isActive && authService && typeof authService.revokeUserSessions === 'function') {
      const rev = await authService.revokeUserSessions({
        targetUserId: userId,
        actor,
      });
      revokedCount = rev.revokedCount ?? 0;
    }

    await recordAudit({
      actor,
      action: 'partner.updated',
      targetType: 'admin_user',
      targetId: userId,
      previousState: { isActive: Boolean(target.is_active) },
      newState: { isActive, revokedSessions: revokedCount },
      requestIpHash,
    });

    return { id: target.id, email: target.email, isActive, revokedSessions: revokedCount };
  }

  async function assignCinemaToPartner({ userId, cinemaId, actor, requestIpHash = null }) {
    if (!UUID_RE.test(String(userId ?? '').trim()) || !UUID_RE.test(String(cinemaId ?? '').trim())) {
      throw new PartnerError('INVALID_ID', 400, 'userId and cinemaId must be valid UUIDs.');
    }

    const [userRes, cinemaRes] = await Promise.all([
      pool.query(`SELECT id, role FROM admin_users WHERE id = $1 LIMIT 1`, [userId]),
      pool.query(
        `SELECT id, city_id, cinema_key, name, data_source FROM cinemas WHERE id = $1 LIMIT 1`,
        [cinemaId]
      ),
    ]);

    const targetUser = userRes.rows[0];
    if (!targetUser || targetUser.role !== 'cinema_partner') {
      throw new PartnerError(
        'INVALID_PARTNER_TARGET',
        422,
        'Target user must be an existing cinema_partner account.'
      );
    }
    const targetCinema = cinemaRes.rows[0];
    if (!targetCinema || targetCinema.data_source !== 'provider') {
      throw new PartnerError(
        'INVALID_CINEMA_TARGET',
        422,
        'Target cinema must be an existing non-demo provider cinema.'
      );
    }

    await pool.query(
      `INSERT INTO cinema_partner_assignments (user_id, cinema_id, city_id, data_source, is_active, assigned_by_user_id)
       VALUES ($1, $2, $3, 'provider', TRUE, $4)
       ON CONFLICT (user_id, cinema_id)
       DO UPDATE SET is_active = TRUE, assigned_by_user_id = EXCLUDED.assigned_by_user_id`,
      [userId, cinemaId, targetCinema.city_id, actor.id]
    );

    await recordAudit({
      actor,
      action: 'partner.cinema_assigned',
      targetType: 'cinema_partner_assignment',
      targetId: `${userId}:${cinemaId}`,
      newState: { userId, cinemaId, cinemaKey: targetCinema.cinema_key },
      requestIpHash,
    });

    return { userId, cinemaId, cinemaKey: targetCinema.cinema_key, cinemaName: targetCinema.name, isActive: true };
  }

  async function unassignCinemaFromPartner({ userId, cinemaId, actor, requestIpHash = null }) {
    if (!UUID_RE.test(String(userId ?? '').trim()) || !UUID_RE.test(String(cinemaId ?? '').trim())) {
      throw new PartnerError('INVALID_ID', 400, 'userId and cinemaId must be valid UUIDs.');
    }

    const res = await pool.query(
      `UPDATE cinema_partner_assignments
          SET is_active = FALSE
        WHERE user_id = $1 AND cinema_id = $2 AND is_active = TRUE
        RETURNING user_id, cinema_id`,
      [userId, cinemaId]
    );

    if (res.rows[0]) {
      await recordAudit({
        actor,
        action: 'partner.cinema_unassigned',
        targetType: 'cinema_partner_assignment',
        targetId: `${userId}:${cinemaId}`,
        newState: { userId, cinemaId, isActive: false },
        requestIpHash,
      });
    }

    return { userId, cinemaId, unassigned: Boolean(res.rows[0]) };
  }

  async function listSubmissionsForReview({ status = 'pending', limit = 50 } = {}) {
    if (!['all', 'pending', 'approved', 'rejected'].includes(status)) {
      throw new PartnerError('INVALID_STATUS', 400, 'status must be all, pending, approved, or rejected.');
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new PartnerError('INVALID_LIMIT', 400, 'limit must be an integer between 1 and 100.');
    }

    const params = [];
    let whereSql = `WHERE ps.data_source = 'provider'`;
    if (status !== 'all') {
      params.push(status);
      whereSql += ` AND ps.status = $${params.length}`;
    }
    params.push(limit);

    const res = await pool.query(
      `SELECT ps.*,
              cin.name AS cinema_name, cin.area AS cinema_area, cin.cinema_key,
              c.name AS city_name,
              u.email AS submitted_by_email, u.display_name AS submitted_by_name,
              rv.email AS reviewed_by_email, rv.display_name AS reviewed_by_name,
              CASE
                WHEN ps.submission_type = 'cinema_profile' THEN
                  jsonb_build_object(
                    'name', COALESCE(cpp.name, cin.name),
                    'brand', COALESCE(cpp.brand, cin.brand),
                    'area', COALESCE(cpp.area, cin.area),
                    'address', COALESCE(cpp.address, cin.address),
                    'formats', CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.formats, 1) > 0 THEN cpp.formats ELSE cin.formats END,
                    'amenities', CASE WHEN cpp.cinema_id IS NOT NULL AND array_length(cpp.amenities, 1) > 0 THEN cpp.amenities ELSE cin.amenities END,
                    'screenCount', COALESCE(cpp.screen_count, cin.screen_count),
                    'baseFeeNote', COALESCE(NULLIF(cpp.base_fee_note, ''), cin.base_fee_note),
                    'officialBookingUrl', COALESCE(cpp.official_booking_url, cin.official_booking_url),
                    'sourceType', COALESCE(cpp.source_type, cin.source_type),
                    'providerName', cin.provider_name
                  )
                ELSE (
                  SELECT jsonb_build_object(
                    'slotKey', s.slot_key,
                    'movieId', s.movie_id,
                    'movieTitle', m.title,
                    'showDate', s.show_date,
                    'displayTime', s.display_time,
                    'period', s.period,
                    'language', s.language,
                    'format', s.format,
                    'rawFormat', s.raw_format,
                    'screenLabel', s.screen_label,
                    'seatTier', s.seat_tier,
                    'availability', s.availability,
                    'seatsNote', s.seats_note,
                    'bookingUrl', s.booking_url,
                    'scheduleStatus', s.schedule_status,
                    'sourceType', s.source_type,
                    'providerName', s.provider_name,
                    'pricing', jsonb_build_object(
                      'pricingCompleteness', s.pricing_completeness,
                      'currency', s.currency,
                      'basePricePaise', s.base_price_paise,
                      'convenienceFeePaise', s.convenience_fee_paise,
                      'taxPaise', s.tax_paise,
                      'finalPayablePaise', s.final_payable_paise,
                      'feeSourceNote', s.fee_source_note
                    )
                  )
                  FROM showtimes s
                  JOIN movies m ON m.id = s.movie_id AND m.data_source = s.data_source
                  WHERE lower(s.slot_key) = lower(ps.target_slot_key)
                    AND s.cinema_id = ps.cinema_id
                    AND s.provider_name = 'cinema-partner'
                    AND s.data_source = 'provider'
                  LIMIT 1
                )
              END AS current_approved
         FROM partner_submissions ps
         JOIN cinemas cin ON cin.id = ps.cinema_id AND cin.data_source = ps.data_source
         LEFT JOIN cinema_partner_profiles cpp
           ON cpp.cinema_id = cin.id AND cpp.city_id = cin.city_id AND cpp.data_source = cin.data_source
         JOIN cities c ON c.id = ps.city_id AND c.data_source = ps.data_source
         JOIN admin_users u ON u.id = ps.submitted_by_user_id
         LEFT JOIN admin_users rv ON rv.id = ps.reviewed_by_user_id
         ${whereSql}
        ORDER BY ps.created_at DESC
        LIMIT $${params.length}`,
      params
    );

    return res.rows.map(mapSubmissionRow);
  }

  async function reviewSubmission({
    submissionId,
    decision,
    reviewNote = null,
    actor,
    requestIpHash = null,
  }) {
    if (!UUID_RE.test(String(submissionId ?? '').trim())) {
      throw new PartnerError('INVALID_SUBMISSION_ID', 400, 'submissionId must be a valid UUID.');
    }
    if (decision !== 'approve' && decision !== 'reject') {
      throw new PartnerError('INVALID_DECISION', 400, 'decision must be "approve" or "reject".');
    }
    if (actor.role === 'cinema_partner') {
      throw new PartnerError(
        'FORBIDDEN',
        403,
        'Cinema partners cannot approve or reject submissions.'
      );
    }

    const cleanNote = cleanOptionalText(reviewNote, 'reviewNote', 500);
    if (decision === 'reject' && !cleanNote) {
      throw new PartnerError(
        'REVIEW_NOTE_REQUIRED',
        400,
        'A clear reason is required when rejecting a submission.'
      );
    }

    return withTransaction(async (client) => {
      const subRes = await client.query(
        `SELECT * FROM partner_submissions WHERE id = $1 LIMIT 1 FOR UPDATE`,
        [submissionId]
      );
      const submission = subRes.rows[0];
      if (!submission) {
        throw new PartnerError('SUBMISSION_NOT_FOUND', 404, 'Partner submission was not found.');
      }
      if (submission.status !== 'pending') {
        throw new PartnerError(
          'ALREADY_REVIEWED',
          409,
          `Submission has already been ${submission.status}.`
        );
      }
      // Strict backend self-approval guard (mirrored by DB CHECK constraint)
      if (submission.submitted_by_user_id === actor.id) {
        throw new PartnerError(
          'SELF_APPROVAL_FORBIDDEN',
          403,
          'You cannot approve or reject your own submission.'
        );
      }

      if (decision === 'reject') {
        const rejRes = await client.query(
          `UPDATE partner_submissions
              SET status = 'rejected',
                  review_note = $2,
                  reviewed_by_user_id = $3,
                  reviewed_at = NOW(),
                  published_at = NULL
            WHERE id = $1
            RETURNING *`,
          [submissionId, cleanNote, actor.id]
        );
        const updated = rejRes.rows[0];
        await recordAudit(
          {
            actor,
            action: 'partner_submission.rejected',
            targetType: 'partner_submission',
            targetId: updated.id,
            previousState: { status: 'pending' },
            newState: { status: 'rejected', reviewNote: cleanNote },
            requestIpHash,
          },
          client
        );
        return mapSubmissionRow({
          ...updated,
          reviewed_by_email: actor.email,
          reviewed_by_name: actor.displayName,
        });
      }

      // APPROVE: publish strictly as source_type='partner', data_source='provider', is_demo=FALSE
      const p = submission.proposed_payload;
      if (submission.submission_type === 'cinema_profile') {
        const validated = validateCinemaProfilePayload(p);
        // Lock canonical cinema row to verify existence/provider scope without mutating provenance
        const cinLockRes = await client.query(
          `SELECT id, city_id, data_source, provider_name, source_type
             FROM cinemas
            WHERE id = $1 AND data_source = 'provider'
            LIMIT 1
            FOR UPDATE`,
          [submission.cinema_id]
        );
        if (!cinLockRes.rows[0]) {
          throw new PartnerError('CINEMA_NOT_FOUND', 404, 'Target provider cinema was not found.');
        }
        // Upsert strictly into cinema_partner_profiles overlay so cinemas.provider_name
        // and cinemas.source_type from external providers are NEVER overwritten.
        await client.query(
          `INSERT INTO cinema_partner_profiles (
             cinema_id, city_id, data_source, name, brand, area, address,
             formats, amenities, screen_count, base_fee_note, official_booking_url,
             source_type, provider_name, approved_by_user_id, approved_at
           )
           VALUES (
             $1, $2, 'provider', $3, $4, $5, $6,
             $7::text[], $8::text[], $9, $10, $11,
             'partner', $12, $13, NOW()
           )
           ON CONFLICT (cinema_id)
           DO UPDATE SET
             name = EXCLUDED.name,
             brand = EXCLUDED.brand,
             area = EXCLUDED.area,
             address = EXCLUDED.address,
             formats = EXCLUDED.formats,
             amenities = EXCLUDED.amenities,
             screen_count = EXCLUDED.screen_count,
             base_fee_note = EXCLUDED.base_fee_note,
             official_booking_url = EXCLUDED.official_booking_url,
             source_type = 'partner',
             provider_name = EXCLUDED.provider_name,
             approved_by_user_id = EXCLUDED.approved_by_user_id,
             approved_at = NOW()`,
          [
            submission.cinema_id,
            submission.city_id,
            validated.name,
            validated.brand,
            validated.area,
            validated.address,
            validated.formats,
            validated.amenities,
            validated.screenCount,
            validated.baseFeeNote,
            validated.officialBookingUrl,
            PARTNER_PROVIDER_NAME,
            actor.id,
          ]
        );
      } else {
        const validated = validateShowtimeSubmissionPayload(p);
        const slotKey = submission.target_slot_key;
        const isActive = validated.scheduleStatus === 'scheduled';

        // Serialize concurrent approval/staging for the same partner slot key
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtext($1))`,
          [`cinecompare_partner_slot:${String(slotKey).trim().toLowerCase()}`]
        );

        const existingOwnerRes = await client.query(
          `SELECT slot_key, cinema_id, source_type
             FROM showtimes
            WHERE lower(slot_key) = lower($1)
              AND provider_name = $2
              AND data_source = 'provider'
            LIMIT 1
            FOR UPDATE`,
          [slotKey, PARTNER_PROVIDER_NAME]
        );
        const existingOwner = existingOwnerRes.rows[0];
        if (
          existingOwner &&
          (existingOwner.cinema_id !== submission.cinema_id ||
            existingOwner.source_type !== 'partner' ||
            existingOwner.slot_key !== slotKey)
        ) {
          throw new PartnerError(
            'SLOT_OWNERSHIP_CONFLICT',
            409,
            'Target showtime slot key conflicts with an existing canonical slot (different cinema, source, or letter casing).'
          );
        }

        const upRes = await client.query(
          `INSERT INTO showtimes (
             slot_key, movie_id, cinema_id, city_id, show_date, starts_at, display_time,
             period, language, format, raw_format, screen_label, seat_tier,
             pricing_completeness, currency, base_price_paise, convenience_fee_paise,
             tax_paise, final_payable_paise, fee_source_note,
             availability, seats_note, booking_url, schedule_status, is_active,
             data_source, is_demo, source_type, provider_name, fetched_at, last_seen_at
           )
           VALUES (
             $1, $2, $3, $4, $5::date, $6::timestamptz, $7,
             $8, $9, $10, $11, $12, $13,
             $14, $15, $16, $17,
             $18, $19, $20,
             $21, $22, $23, $24, $25,
             'provider', FALSE, 'partner', $26, NOW(), NOW()
           )
           ON CONFLICT (slot_key, provider_name, data_source)
           DO UPDATE SET
             movie_id = EXCLUDED.movie_id,
             show_date = EXCLUDED.show_date,
             starts_at = EXCLUDED.starts_at,
             display_time = EXCLUDED.display_time,
             period = EXCLUDED.period,
             language = EXCLUDED.language,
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
             source_type = 'partner',
             fetched_at = NOW(),
             last_seen_at = NOW()
           WHERE showtimes.cinema_id = EXCLUDED.cinema_id
             AND showtimes.source_type = 'partner'
           RETURNING cinema_id`,
          [
            slotKey,
            validated.movieId,
            submission.cinema_id,
            submission.city_id,
            validated.showDate,
            validated.startsAt,
            validated.displayTime,
            validated.period,
            validated.language,
            validated.format,
            validated.rawFormat,
            validated.screenLabel,
            validated.seatTier,
            validated.pricing.pricingCompleteness,
            validated.pricing.currency,
            validated.pricing.basePricePaise,
            validated.pricing.convenienceFeePaise,
            validated.pricing.taxPaise,
            validated.pricing.finalPayablePaise,
            validated.pricing.feeSourceNote,
            validated.availability,
            validated.seatsNote,
            validated.bookingUrl,
            validated.scheduleStatus,
            isActive,
            PARTNER_PROVIDER_NAME,
          ]
        );
        if (!upRes.rows?.[0]) {
          throw new PartnerError(
            'SLOT_OWNERSHIP_CONFLICT',
            409,
            'Target showtime slot key could not be updated due to ownership mismatch.'
          );
        }

        await client.query(
          `INSERT INTO movie_city_availability (movie_id, city_id, data_source, first_show_date, last_show_date)
           VALUES ($1, $2, 'provider', $3::date, $3::date)
           ON CONFLICT (movie_id, city_id, data_source)
           DO UPDATE SET
             first_show_date = LEAST(COALESCE(movie_city_availability.first_show_date, EXCLUDED.first_show_date), EXCLUDED.first_show_date),
             last_show_date = GREATEST(COALESCE(movie_city_availability.last_show_date, EXCLUDED.last_show_date), EXCLUDED.last_show_date)`,
          [validated.movieId, submission.city_id, validated.showDate]
        );
      }

      const appRes = await client.query(
        `UPDATE partner_submissions
            SET status = 'approved',
                review_note = $2,
                reviewed_by_user_id = $3,
                reviewed_at = NOW(),
                published_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [submissionId, cleanNote, actor.id]
      );
      const updated = appRes.rows[0];

      await recordAudit(
        {
          actor,
          action: 'partner_submission.approved',
          targetType: 'partner_submission',
          targetId: updated.id,
          previousState: { status: 'pending' },
          newState: {
            status: 'approved',
            cinemaId: updated.cinema_id,
            submissionType: updated.submission_type,
            targetSlotKey: updated.target_slot_key,
            sourceType: PARTNER_SOURCE_TYPE,
            reviewNote: cleanNote,
          },
          requestIpHash,
        },
        client
      );

      return mapSubmissionRow({
        ...updated,
        reviewed_by_email: actor.email,
        reviewed_by_name: actor.displayName,
      });
    });
  }

  return Object.freeze({
    listAssignedCinemas,
    getAssignedCinemaWorkspace,
    createSubmission,
    updatePendingSubmission,
    listProviderCinemas,
    listPartnerAccounts,
    createPartnerAccount,
    updatePartnerAccountStatus,
    assignCinemaToPartner,
    unassignCinemaFromPartner,
    listSubmissionsForReview,
    reviewSubmission,
  });
}
