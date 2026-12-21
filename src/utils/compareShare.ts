import type { CinemaDataAdapter } from '../services/cinemaAdapter';
import type { AvailabilityStatus, ScreenFormat, SelectedComparisonItem } from '../types/cinecompare';
import { isPastDateKey, isValidIsoDateKey } from './dates';
import { calculateDemoPricing, clampTicketQuantity } from './pricing';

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

const VALID_AVAILABILITY = new Set<AvailabilityStatus>(['available', 'filling_fast', 'limited']);
const VALID_FORMATS = new Set<ScreenFormat>([
  '2D',
  'IMAX',
  'Dolby Atmos',
  '4DX',
  'Laser',
  'Gold Class',
]);
const VALID_PERIODS = new Set(['Morning', 'Matinee', 'Evening', 'Night']);
const VALID_TIERS = new Set(['Classic', 'Prime', 'Executive', 'Recliner']);

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

function isSafeToken(val: string): boolean {
  return val.length > 0 && val.length <= 80 && !val.includes('|') && !val.includes(',');
}

/**
 * Safely validates and normalizes a persisted comparison item from localStorage,
 * recomputing demo taxes & final total via `calculateDemoPricing()`.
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
    typeof slotObj.basePriceInr !== 'number' ||
    !Number.isFinite(slotObj.basePriceInr) ||
    slotObj.basePriceInr < 0 ||
    typeof slotObj.convenienceFeeInr !== 'number' ||
    !Number.isFinite(slotObj.convenienceFeeInr) ||
    slotObj.convenienceFeeInr < 0 ||
    !VALID_AVAILABILITY.has(slotObj.availability as AvailabilityStatus) ||
    !VALID_FORMATS.has(slotObj.format as ScreenFormat) ||
    !VALID_PERIODS.has(slotObj.period as string) ||
    !VALID_TIERS.has(slotObj.seatTier as string)
  ) {
    return null;
  }

  const pricing = calculateDemoPricing(slotObj.basePriceInr, slotObj.convenienceFeeInr);
  const posterUrl =
    obj.moviePosterUrl === null
      ? null
      : isNonEmptyString(obj.moviePosterUrl)
        ? obj.moviePosterUrl
        : null;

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
      availability: slotObj.availability as AvailabilityStatus,
      seatsNote: isNonEmptyString(slotObj.seatsNote)
        ? slotObj.seatsNote
        : 'Demo schedule label',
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

      const pricing = calculateDemoPricing(slot.basePriceInr, slot.convenienceFeeInr);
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
        slot: {
          ...slot,
          basePriceInr: pricing.basePriceInr,
          convenienceFeeInr: pricing.convenienceFeeInr,
          taxesInr: pricing.taxesInr,
          finalPayableInr: pricing.finalPayableInr,
        },
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      skippedCount++;
    }
  }

  return { items, skippedCount };
}
