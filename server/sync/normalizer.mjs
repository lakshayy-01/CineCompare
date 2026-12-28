import {
  AVAILABILITY_VALUES,
  CANONICAL_FORMATS,
  sanitizeBookingUrl,
  SCHEDULE_STATUS_VALUES,
  SEAT_TIERS,
} from './contracts.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const IST_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const IST_HOUR_24_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  hour12: false,
});

export function getTodayIstDateKey(now = new Date()) {
  const parts = IST_DATE_FORMATTER.formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

export function isValidIsoDateKey(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

export function toSlug(input) {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Normalizes a partner screen/format label into CineCompare's canonical ScreenFormat
 * while always preserving the exact original raw string in `rawFormat`.
 *
 * NOTE ON COMBINED FORMATS:
 * Because `format` is a single canonical `ScreenFormat` value, `'IMAX 3D'` maps to
 * `'3D IMAX'` and standalone `'3D'` stays `'3D'`. Other multi-attribute labels such
 * as `'Dolby Atmos 3D'`, `'4DX 3D'`, `'3D Laser'`, or `'Gold Class 3D'` normalize to
 * their primary experience format (`'Dolby Atmos'`, `'4DX'`, `'Laser'`, `'Gold Class'`),
 * while the full original label is ALWAYS preserved verbatim in `rawFormat`.
 */
export function normalizeFormat(rawInput) {
  const rawFormat = typeof rawInput === 'string' && rawInput.trim() ? rawInput.trim() : null;
  if (!rawFormat) {
    return { format: '2D', rawFormat: null, warning: null };
  }
  if (CANONICAL_FORMATS.has(rawFormat)) {
    return { format: rawFormat, rawFormat, warning: null };
  }
  const upper = rawFormat.toUpperCase();
  if (upper.includes('IMAX') && upper.includes('3D')) {
    return { format: '3D IMAX', rawFormat, warning: null };
  }
  if (upper.includes('IMAX')) return { format: 'IMAX', rawFormat, warning: null };
  if (upper.includes('4DX') || upper.includes('MX4D')) return { format: '4DX', rawFormat, warning: null };
  if (upper.includes('ATMOS')) return { format: 'Dolby Atmos', rawFormat, warning: null };
  if (upper.includes('SCREENX') || upper.includes('SCREEN X')) {
    return { format: 'ScreenX', rawFormat, warning: null };
  }
  if (upper.includes('ONYX')) return { format: 'Onyx', rawFormat, warning: null };
  if (/\bICE\b/.test(upper)) return { format: 'ICE', rawFormat, warning: null };
  if (upper.includes('LASER')) return { format: 'Laser', rawFormat, warning: null };
  if (upper.includes('GOLD') || upper.includes('RECLINER') || upper.includes('LUXE') || upper.includes('VIP')) {
    return { format: 'Gold Class', rawFormat, warning: null };
  }
  if (upper === '3D' || /\b3D\b/.test(upper)) {
    return { format: '3D', rawFormat, warning: null };
  }
  if (upper === '2D' || upper === 'STANDARD' || upper === 'REGULAR') {
    return { format: '2D', rawFormat, warning: null };
  }
  return {
    format: '2D',
    rawFormat,
    warning: `Unmapped format "${rawFormat}" normalized to "2D" (rawFormat preserved).`,
  };
}

function toOptionalNonNegativePaise(value, fieldName) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    const err = new Error(`Invalid monetary value for ${fieldName}: ${value}`);
    err.name = 'ValidationError';
    throw err;
  }
  return Math.round(value);
}

/**
 * STRICT HONESTY RULE:
 * Never coerces missing/null/undefined convenience fees or taxes to 0.
 * Returns one of:
 *   - pricingCompleteness: 'full'      (all 4 integer paise values present & exact sum verified)
 *   - pricingCompleteness: 'base_only' (basePricePaise present; fee/tax/final strictly null)
 *   - pricingCompleteness: 'none'      (all 4 strictly null)
 */
export function normalizePricing(rawPricing) {
  if (!rawPricing || typeof rawPricing !== 'object') {
    return {
      pricingCompleteness: 'none',
      currency: 'INR',
      basePricePaise: null,
      convenienceFeePaise: null,
      taxPaise: null,
      finalPayablePaise: null,
      feeSourceNote: 'Pricing not provided by source.',
    };
  }

  const currency =
    typeof rawPricing.currency === 'string' && /^[A-Z]{3}$/.test(rawPricing.currency.trim())
      ? rawPricing.currency.trim()
      : 'INR';

  const basePricePaise = toOptionalNonNegativePaise(rawPricing.basePricePaise, 'basePricePaise');
  const convenienceFeePaise = toOptionalNonNegativePaise(
    rawPricing.convenienceFeePaise,
    'convenienceFeePaise'
  );
  const taxPaise = toOptionalNonNegativePaise(rawPricing.taxPaise, 'taxPaise');
  const suppliedFinal = toOptionalNonNegativePaise(rawPricing.finalPayablePaise, 'finalPayablePaise');

  if (basePricePaise === null) {
    if (convenienceFeePaise !== null || taxPaise !== null || suppliedFinal !== null) {
      const err = new Error('Cannot accept fee/tax/final price when basePricePaise is missing.');
      err.name = 'ValidationError';
      throw err;
    }
    return {
      pricingCompleteness: 'none',
      currency,
      basePricePaise: null,
      convenienceFeePaise: null,
      taxPaise: null,
      finalPayablePaise: null,
      feeSourceNote: rawPricing.feeSourceNote ?? 'Pricing not provided by source.',
    };
  }

  // If either fee OR tax is absent, keep pricing strictly 'base_only' — NEVER fabricate 0!
  if (convenienceFeePaise === null || taxPaise === null) {
    return {
      pricingCompleteness: 'base_only',
      currency,
      basePricePaise,
      convenienceFeePaise: null,
      taxPaise: null,
      finalPayablePaise: null,
      feeSourceNote:
        rawPricing.feeSourceNote ?? 'Convenience fee and taxes verified at booking partner.',
    };
  }

  const expectedFinal = basePricePaise + convenienceFeePaise + taxPaise;
  if (suppliedFinal !== null && suppliedFinal !== expectedFinal) {
    const err = new Error(
      `Pricing sum mismatch: finalPayablePaise=${suppliedFinal} !== base(${basePricePaise}) + fee(${convenienceFeePaise}) + tax(${taxPaise}) = ${expectedFinal}.`
    );
    err.name = 'ValidationError';
    throw err;
  }

  return {
    pricingCompleteness: 'full',
    currency,
    basePricePaise,
    convenienceFeePaise,
    taxPaise,
    finalPayablePaise: expectedFinal,
    feeSourceNote: rawPricing.feeSourceNote ?? null,
  };
}

export function derivePeriodFromIstHour(hour24) {
  if (hour24 < 12) return 'Morning';
  if (hour24 < 16) return 'Matinee';
  if (hour24 < 21) return 'Evening';
  return 'Night';
}

/**
 * Normalizes a raw provider showtime payload into a strict Phase 6D database record.
 */
export function normalizeShowtimeRecord(raw, context) {
  const warnings = [];
  if (!raw || typeof raw !== 'object') {
    const err = new Error('Showtime record must be an object.');
    err.name = 'ValidationError';
    throw err;
  }
  const { providerName, dataSource } = context;
  if (dataSource !== 'demo' && dataSource !== 'provider') {
    const err = new Error(`Invalid dataSource "${dataSource}".`);
    err.name = 'ValidationError';
    throw err;
  }

  const externalId = typeof raw.externalId === 'string' ? raw.externalId.trim() : '';
  const cityKey = typeof raw.cityKey === 'string' ? raw.cityKey.trim() : '';
  const movieKey = typeof raw.movieKey === 'string' ? raw.movieKey.trim() : '';
  const cinemaKey = typeof raw.cinemaKey === 'string' ? raw.cinemaKey.trim() : '';
  const language = typeof raw.language === 'string' ? raw.language.trim() : '';

  if (!externalId || !cityKey || !movieKey || !cinemaKey || !language) {
    const err = new Error('Showtime record missing required externalId/cityKey/movieKey/cinemaKey/language.');
    err.name = 'ValidationError';
    throw err;
  }

  const startsAtDate = new Date(raw.startsAt);
  if (Number.isNaN(startsAtDate.getTime())) {
    const err = new Error(`Invalid startsAt timestamp "${raw.startsAt}" on showtime ${externalId}.`);
    err.name = 'ValidationError';
    throw err;
  }

  const showDate = raw.showDate ?? getTodayIstDateKey(startsAtDate);
  if (!isValidIsoDateKey(showDate)) {
    const err = new Error(`Invalid IST showDate "${showDate}" on showtime ${externalId}.`);
    err.name = 'ValidationError';
    throw err;
  }

  const displayTime =
    typeof raw.displayTime === 'string' && raw.displayTime.trim()
      ? raw.displayTime.trim()
      : IST_TIME_FORMATTER.format(startsAtDate);

  const istHour = Number(IST_HOUR_24_FORMATTER.format(startsAtDate)) % 24;
  const period =
    raw.period && ['Morning', 'Matinee', 'Evening', 'Night'].includes(raw.period)
      ? raw.period
      : derivePeriodFromIstHour(istHour);

  const fmt = normalizeFormat(raw.format);
  if (fmt.warning) warnings.push(fmt.warning);

  const seatTier = SEAT_TIERS.has(raw.seatTier) ? raw.seatTier : 'Classic';
  let availability = 'unknown';
  if (AVAILABILITY_VALUES.has(raw.availability)) {
    availability = raw.availability;
  } else if (
    dataSource === 'demo' &&
    (raw.availability === undefined || raw.availability === null)
  ) {
    availability = 'available';
  } else if (
    raw.availability !== undefined &&
    raw.availability !== null &&
    String(raw.availability).trim() !== ''
  ) {
    warnings.push(
      `Unrecognized availability "${String(raw.availability).trim()}" mapped to "unknown".`
    );
  }
  const scheduleStatus = SCHEDULE_STATUS_VALUES.has(raw.scheduleStatus)
    ? raw.scheduleStatus
    : 'scheduled';

  const pricing = normalizePricing(raw.pricing);
  if (dataSource === 'demo' && pricing.pricingCompleteness !== 'full') {
    const err = new Error('Demo records must provide full pricing breakdown.');
    err.name = 'ValidationError';
    throw err;
  }

  const bookingUrl = sanitizeBookingUrl(raw.bookingUrl);
  if (raw.bookingUrl && !bookingUrl) {
    warnings.push(`Rejected non-HTTPS or invalid bookingUrl on showtime "${externalId}".`);
  }

  const slotKey =
    typeof raw.slotKey === 'string' && raw.slotKey.trim()
      ? raw.slotKey.trim()
      : `${toSlug(providerName)}-${cinemaKey}-${showDate}-${toSlug(externalId)}`;

  return {
    record: {
      externalId,
      slotKey,
      cityKey,
      movieKey,
      cinemaKey,
      showDate,
      startsAt: startsAtDate.toISOString(),
      displayTime,
      period,
      language,
      format: fmt.format,
      rawFormat: fmt.rawFormat,
      screenLabel: typeof raw.screenLabel === 'string' && raw.screenLabel.trim() ? raw.screenLabel.trim() : null,
      seatTier,
      ...pricing,
      availability,
      seatsNote: typeof raw.seatsNote === 'string' ? raw.seatsNote.trim() : '',
      bookingUrl,
      scheduleStatus,
      isActive: scheduleStatus === 'scheduled',
      dataSource,
      isDemo: dataSource === 'demo',
      providerName,
    },
    warnings,
  };
}
