import type { CinemaDataAdapter } from '../services/cinemaAdapter';
import type {
  AvailabilityStatus,
  PricingCompleteness,
  ScheduleStatus,
  ScreenFormat,
  SelectedComparisonItem,
  SourceMeta,
} from '../types/cinecompare';
import { isPastDateKey, isValidIsoDateKey } from './dates';
import { calculateDemoPricing, clampTicketQuantity, resolveSlotPricing } from './pricing';
import { hasProviderIndicators, sanitizeHttpsUrl } from './source';

export const MAX_COMPARE_ITEMS = 4;

export interface ShareComparisonRef {
  cityId: string;
  movieId: string;
  cinemaId: string;
  dateKey: string;
  language: string;
  slotId: string;
}

export interface PersistedCompareState {
  items: SelectedComparisonItem[];
  ticketCount: number;
}

const VALID_AVAILABILITY = new Set<AvailabilityStatus>([
  'available',
  'filling_fast',
  'limited',
  'sold_out',
  'unknown',
]);
const VALID_FORMATS = new Set<ScreenFormat>([
  '2D',
  '3D',
  'IMAX',
  '3D IMAX',
  'Dolby Atmos',
  '4DX',
  'Laser',
  'Gold Class',
  'ScreenX',
  'Onyx',
  'ICE',
]);
const VALID_COMPLETENESS = new Set<PricingCompleteness>(['full', 'base_only', 'none']);
const VALID_SCHEDULE_STATUS = new Set<ScheduleStatus>([
  'scheduled',
  'cancelled',
  'expired',
  'removed_from_feed',
]);
const VALID_PERIODS = new Set(['Morning', 'Matinee', 'Evening', 'Night']);
const VALID_TIERS = new Set(['Classic', 'Prime', 'Executive', 'Recliner']);

function toOptionalNonNegativeNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : null;
}

function sanitizeSourceMeta(raw: unknown): SourceMeta | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.isDemo !== 'boolean' ||
    !isNonEmptyString(obj.providerName) ||
    !isNonEmptyString(obj.fetchedAt) ||
    typeof obj.isStale !== 'boolean'
  ) {
    return undefined;
  }
  return {
    isDemo: obj.isDemo,
    providerName: obj.providerName,
    fetchedAt: obj.fetchedAt,
    isStale: obj.isStale,
    attributionText: isNonEmptyString(obj.attributionText) ? obj.attributionText : null,
    attributionUrl: sanitizeHttpsUrl(obj.attributionUrl),
    pricingCompleteness: VALID_COMPLETENESS.has(obj.pricingCompleteness as PricingCompleteness)
      ? (obj.pricingCompleteness as PricingCompleteness)
      : undefined,
  };
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isSafeToken(val: string): boolean {
  return val.length > 0 && val.length <= 80 && !val.includes('|') && !val.includes(',');
}

/**
 * Safely validates and normalizes a persisted comparison item from localStorage.
 * - Demo records recompute taxes & final total via `calculateDemoPricing()`.
 * - Provider records preserve nullable pricing fields (`full`/`base_only`/`none`)
 *   verbatim and NEVER apply demo GST.
 */
export function sanitizeComparisonItem(raw: unknown): SelectedComparisonItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const slotObj = obj.slot as Record<string, unknown> | undefined;

  if (!slotObj || typeof slotObj !== 'object') return null;

  if (
    !isNonEmptyString(obj.key) ||
    !isNonEmptyString(obj.movieId) ||
    !isNonEmptyString(obj.movieTitle) ||
    !isNonEmptyString(obj.movieSlug) ||
    !isNonEmptyString(obj.language) ||
    !isNonEmptyString(obj.cinemaId) ||
    !isNonEmptyString(obj.cinemaName) ||
    !isNonEmptyString(obj.cinemaArea) ||
    !isNonEmptyString(obj.cityId) ||
    !isNonEmptyString(obj.dateKey) ||
    !isValidIsoDateKey(obj.dateKey) ||
    isPastDateKey(obj.dateKey) ||
    typeof obj.distanceKm !== 'number' ||
    !Number.isFinite(obj.distanceKm) ||
    obj.distanceKm < 0
  ) {
    return null;
  }

  if (
    !isNonEmptyString(slotObj.id) ||
    !isNonEmptyString(slotObj.time) ||
    !VALID_AVAILABILITY.has(slotObj.availability as AvailabilityStatus) ||
    !VALID_FORMATS.has(slotObj.format as ScreenFormat) ||
    !VALID_PERIODS.has(slotObj.period as string) ||
    !VALID_TIERS.has(slotObj.seatTier as string)
  ) {
    return null;
  }

  const sourceMeta = sanitizeSourceMeta(obj.sourceMeta);
  const rawSlotProviderHints = hasProviderIndicators({
    providerName: isNonEmptyString(slotObj.providerName) ? slotObj.providerName : undefined,
    pricingCompleteness: VALID_COMPLETENESS.has(slotObj.pricingCompleteness as PricingCompleteness)
      ? (slotObj.pricingCompleteness as PricingCompleteness)
      : undefined,
    pricingDetails:
      slotObj.pricingDetails && typeof slotObj.pricingDetails === 'object'
        ? (slotObj.pricingDetails as SelectedComparisonItem['slot']['pricingDetails'])
        : undefined,
  });
  const isDemo =
    sourceMeta
      ? sourceMeta.isDemo
      : typeof obj.isDemo === 'boolean'
        ? obj.isDemo
        : !rawSlotProviderHints;

  const posterUrl =
    obj.moviePosterUrl === null
      ? null
      : isNonEmptyString(obj.moviePosterUrl)
        ? obj.moviePosterUrl
        : null;

  const bookingUrl = sanitizeHttpsUrl(slotObj.bookingUrl);
  const scheduleStatus = VALID_SCHEDULE_STATUS.has(slotObj.scheduleStatus as ScheduleStatus)
    ? (slotObj.scheduleStatus as ScheduleStatus)
    : undefined;
  const providerName = isNonEmptyString(slotObj.providerName) ? slotObj.providerName : undefined;
  const rawFormat = isNonEmptyString(slotObj.rawFormat) ? slotObj.rawFormat : null;
  const rawDetails =
    slotObj.pricingDetails && typeof slotObj.pricingDetails === 'object'
      ? (slotObj.pricingDetails as Record<string, unknown>)
      : null;

  if (isDemo) {
    if (
      typeof slotObj.basePriceInr !== 'number' ||
      !Number.isFinite(slotObj.basePriceInr) ||
      slotObj.basePriceInr < 0 ||
      typeof slotObj.convenienceFeeInr !== 'number' ||
      !Number.isFinite(slotObj.convenienceFeeInr) ||
      slotObj.convenienceFeeInr < 0
    ) {
      return null;
    }

    const pricing = calculateDemoPricing(slotObj.basePriceInr, slotObj.convenienceFeeInr);
    return {
      key: obj.key,
      movieId: obj.movieId,
      movieTitle: obj.movieTitle,
      moviePosterUrl: posterUrl,
      movieSlug: obj.movieSlug,
      language: obj.language,
      cinemaId: obj.cinemaId,
      cinemaName: obj.cinemaName,
      cinemaArea: obj.cinemaArea,
      cityId: obj.cityId,
      distanceKm: obj.distanceKm,
      dateKey: obj.dateKey,
      isDemo: true,
      sourceMeta,
      slot: {
        id: slotObj.id,
        time: slotObj.time,
        period: slotObj.period as SelectedComparisonItem['slot']['period'],
        format: slotObj.format as ScreenFormat,
        screenLabel: isNonEmptyString(slotObj.screenLabel) ? slotObj.screenLabel : undefined,
        seatTier: slotObj.seatTier as SelectedComparisonItem['slot']['seatTier'],
        basePriceInr: pricing.basePriceInr,
        convenienceFeeInr: pricing.convenienceFeeInr,
        taxesInr: pricing.taxesInr,
        finalPayableInr: pricing.finalPayableInr,
        pricingCompleteness: 'full',
        availability: slotObj.availability as AvailabilityStatus,
        seatsNote: isNonEmptyString(slotObj.seatsNote)
          ? slotObj.seatsNote
          : 'Demo schedule label',
        providerName,
        rawFormat,
        bookingUrl,
        scheduleStatus,
      },
    };
  }

  // Provider record: preserve nullable pricing fields and NEVER apply 18% demo GST.
  const basePriceInr = toOptionalNonNegativeNumber(slotObj.basePriceInr);
  const convenienceFeeInr = toOptionalNonNegativeNumber(slotObj.convenienceFeeInr);
  const taxesInr = toOptionalNonNegativeNumber(slotObj.taxesInr);
  const finalPayableInr = toOptionalNonNegativeNumber(slotObj.finalPayableInr);
  const rawCompleteness = VALID_COMPLETENESS.has(slotObj.pricingCompleteness as PricingCompleteness)
    ? (slotObj.pricingCompleteness as PricingCompleteness)
    : undefined;
  const resolved = resolveSlotPricing(
    {
      basePriceInr,
      convenienceFeeInr,
      taxesInr,
      finalPayableInr,
      pricingCompleteness: rawCompleteness,
      pricingDetails: rawDetails
        ? {
            completeness: VALID_COMPLETENESS.has(rawDetails.completeness as PricingCompleteness)
              ? (rawDetails.completeness as PricingCompleteness)
              : 'none',
            currency: isNonEmptyString(rawDetails.currency) ? rawDetails.currency : 'INR',
            basePriceInr: toOptionalNonNegativeNumber(rawDetails.basePriceInr),
            convenienceFeeInr: toOptionalNonNegativeNumber(rawDetails.convenienceFeeInr),
            taxesInr: toOptionalNonNegativeNumber(rawDetails.taxesInr),
            finalPayableInr: toOptionalNonNegativeNumber(rawDetails.finalPayableInr),
            feeSourceNote: isNonEmptyString(rawDetails.feeSourceNote)
              ? rawDetails.feeSourceNote
              : null,
          }
        : undefined,
    },
    1,
    false
  );

  return {
    key: obj.key,
    movieId: obj.movieId,
    movieTitle: obj.movieTitle,
    moviePosterUrl: posterUrl,
    movieSlug: obj.movieSlug,
    language: obj.language,
    cinemaId: obj.cinemaId,
    cinemaName: obj.cinemaName,
    cinemaArea: obj.cinemaArea,
    cityId: obj.cityId,
    distanceKm: obj.distanceKm,
    dateKey: obj.dateKey,
    isDemo: false,
    sourceMeta,
    slot: {
      id: slotObj.id,
      time: slotObj.time,
      period: slotObj.period as SelectedComparisonItem['slot']['period'],
      format: slotObj.format as ScreenFormat,
      screenLabel: isNonEmptyString(slotObj.screenLabel) ? slotObj.screenLabel : undefined,
      seatTier: slotObj.seatTier as SelectedComparisonItem['slot']['seatTier'],
      basePriceInr: resolved.perTicket.basePriceInr,
      convenienceFeeInr: resolved.perTicket.convenienceFeeInr,
      taxesInr: resolved.perTicket.taxesInr,
      finalPayableInr: resolved.perTicket.finalPayableInr,
      pricingCompleteness: resolved.completeness,
      pricingDetails: {
        completeness: resolved.completeness,
        currency: resolved.perTicket.currency,
        basePriceInr: resolved.perTicket.basePriceInr,
        convenienceFeeInr: resolved.perTicket.convenienceFeeInr,
        taxesInr: resolved.perTicket.taxesInr,
        finalPayableInr: resolved.perTicket.finalPayableInr,
        feeSourceNote: resolved.perTicket.feeSourceNote,
      },
      availability: slotObj.availability as AvailabilityStatus,
      seatsNote: isNonEmptyString(slotObj.seatsNote) ? slotObj.seatsNote : '',
      providerName,
      rawFormat,
      bookingUrl,
      scheduleStatus,
    },
  };
}

export function sanitizePersistedCompareState(raw: unknown): {
  state: PersistedCompareState;
  droppedCount: number;
} {
  if (!raw || typeof raw !== 'object') {
    return { state: { items: [], ticketCount: 1 }, droppedCount: 0 };
  }

  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const seenKeys = new Set<string>();
  const validItems: SelectedComparisonItem[] = [];
  let droppedCount = 0;

  for (const candidate of rawItems) {
    const clean = sanitizeComparisonItem(candidate);
    if (!clean || seenKeys.has(clean.key) || validItems.length >= MAX_COMPARE_ITEMS) {
      droppedCount++;
      continue;
    }
    seenKeys.add(clean.key);
    validItems.push(clean);
  }

  const rawQty = typeof obj.ticketCount === 'number' ? obj.ticketCount : 1;
  return {
    state: {
      items: validItems,
      ticketCount: clampTicketQuantity(rawQty),
    },
    droppedCount,
  };
}

/**
 * Encodes selected comparison items and ticket quantity into a compact,
 * unambiguous URL query string (`?items=...&qty=...`).
 */
export function encodeCompareShareQuery(
  items: SelectedComparisonItem[],
  ticketCount: number
): string {
  const params = new URLSearchParams();
  const safeItems = items.slice(0, MAX_COMPARE_ITEMS);

  if (safeItems.length > 0) {
    const tokens = safeItems
      .map((item) => [
        item.cityId,
        item.movieId,
        item.cinemaId,
        item.dateKey,
        item.language,
        item.slot.id,
      ])
      .filter((parts) => parts.every(isSafeToken))
      .map((parts) => parts.join('|'));

    if (tokens.length > 0) {
      params.set('items', tokens.join(','));
    }
  }

  const qty = clampTicketQuantity(ticketCount);
  if (qty > 1) {
    params.set('qty', String(qty));
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function parseCompareShareParams(search: string): {
  hasShareParams: boolean;
  refs: ShareComparisonRef[];
  ticketCount: number;
  skippedCount: number;
} {
  const params = new URLSearchParams(search);
  const rawItems = params.get('items');
  const rawQty = params.get('qty');
  const hasShareParams = rawItems !== null || rawQty !== null;

  const parsedQty = rawQty !== null ? Number(rawQty) : 1;
  const ticketCount = clampTicketQuantity(parsedQty);

  if (!rawItems) {
    return { hasShareParams, refs: [], ticketCount, skippedCount: 0 };
  }

  const refs: ShareComparisonRef[] = [];
  const seen = new Set<string>();
  let skippedCount = 0;

  for (const token of rawItems.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|');
    if (parts.length !== 6 || parts.some((p) => !p.trim())) {
      skippedCount++;
      continue;
    }

    const [cityId, movieId, cinemaId, dateKey, language, slotId] = parts.map((p) => p.trim());
    // Reject legacy relative date keys ('today', 'tomorrow', 'fri') and invalid/past dates
    if (!isValidIsoDateKey(dateKey) || isPastDateKey(dateKey)) {
      skippedCount++;
      continue;
    }
    const signature = `${cityId}|${movieId}|${cinemaId}|${dateKey}|${language}|${slotId}`;
    if (seen.has(signature) || refs.length >= MAX_COMPARE_ITEMS) {
      skippedCount++;
      continue;
    }
    seen.add(signature);
    refs.push({ cityId, movieId, cinemaId, dateKey, language, slotId });
  }

  return { hasShareParams, refs, ticketCount, skippedCount };
}

/**
 * Safely hydrates shared comparison URL references through the active adapter.
 * Outdated, malformed, or unavailable references are skipped cleanly without
 * throwing or fabricating fake showtimes.
 */
export async function hydrateSharedComparisonItems(
  refs: ShareComparisonRef[],
  adapter: CinemaDataAdapter,
  options?: { signal?: AbortSignal }
): Promise<{ items: SelectedComparisonItem[]; skippedCount: number }> {
  if (refs.length === 0) return { items: [], skippedCount: 0 };

  const movies = await adapter.getMovies({ signal: options?.signal });
  const movieById = new Map(movies.map((m) => [m.id, m]));
  const items: SelectedComparisonItem[] = [];
  const seenKeys = new Set<string>();
  let skippedCount = 0;

  for (const ref of refs) {
    if (options?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (!isValidIsoDateKey(ref.dateKey) || isPastDateKey(ref.dateKey)) {
      skippedCount++;
      continue;
    }
    const movie = movieById.get(ref.movieId);
    if (!movie || movie.releaseStatus !== 'now_showing') {
      skippedCount++;
      continue;
    }
    if (!movie.languages.includes(ref.language)) {
      skippedCount++;
      continue;
    }

    try {
      const offers = await adapter.getShowtimeOffers({
        movieId: ref.movieId,
        cityId: ref.cityId,
        dateKey: ref.dateKey,
        language: ref.language,
        signal: options?.signal,
      });
      const offer = offers.find((o) => o.cinemaId === ref.cinemaId);
      const slot = offer?.showtimes.find((s) => s.id === ref.slotId);
      if (!offer || !slot) {
        skippedCount++;
        continue;
      }

      const key = `${offer.id}:${slot.id}`;
      if (seenKeys.has(key) || items.length >= MAX_COMPARE_ITEMS) {
        skippedCount++;
        continue;
      }
      seenKeys.add(key);

      const offerIsDemo = offer.sourceMeta?.isDemo ?? offer.isDemo;
      const resolved = resolveSlotPricing(slot, 1, offerIsDemo);
      items.push({
        key,
        movieId: movie.id,
        movieTitle: movie.title,
        moviePosterUrl: movie.posterUrl,
        movieSlug: movie.slug,
        language: offer.language,
        cinemaId: offer.cinemaId,
        cinemaName: offer.cinemaName,
        cinemaArea: offer.cinemaArea,
        cityId: offer.cityId,
        distanceKm: offer.distanceKm,
        dateKey: offer.dateKey,
        isDemo: offerIsDemo,
        sourceMeta: offer.sourceMeta,
        slot: {
          ...slot,
          basePriceInr: resolved.perTicket.basePriceInr,
          convenienceFeeInr: resolved.perTicket.convenienceFeeInr,
          taxesInr: resolved.perTicket.taxesInr,
          finalPayableInr: resolved.perTicket.finalPayableInr,
          pricingCompleteness: resolved.completeness,
          bookingUrl: sanitizeHttpsUrl(slot.bookingUrl),
        },
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      skippedCount++;
    }
  }

  return { items, skippedCount };
}
