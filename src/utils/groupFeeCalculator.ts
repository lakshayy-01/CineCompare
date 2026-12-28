import type { CinemaShowtimeEntry, ShowtimePeriod } from '../types/cinecompare';
import {
  calculateGroupDemoPricing,
  clampTicketQuantity,
  type GroupDemoPriceBreakdown,
} from './pricing';

export interface GroupFeeOption {
  entry: CinemaShowtimeEntry;
  pricing: GroupDemoPriceBreakdown;
}

export interface GroupFeeComparisonResult {
  status: 'ok' | 'empty';
  quantity: number;
  optionCount: number;
  cheapest: GroupFeeOption | null;
  mostExpensive: GroupFeeOption | null;
  differencePerTicketInr: number;
  differenceGroupInr: number;
  isTie: boolean;
}

/**
 * Pure helper comparing the cheapest and most expensive illustrative demo
 * cinema options for a given movie, time window, and ticket quantity (1–10).
 * Always derives totals through `calculateGroupDemoPricing()` (single source of truth).
 */
export function computeGroupFeeComparison(params: {
  showtimesByCinema: Record<string, CinemaShowtimeEntry[]>;
  movieId: string;
  period: ShowtimePeriod;
  quantity: number;
}): GroupFeeComparisonResult {
  const { showtimesByCinema, movieId, period, quantity } = params;
  const safeQuantity = clampTicketQuantity(quantity);

  if (!movieId) {
    return {
      status: 'empty',
      quantity: safeQuantity,
      optionCount: 0,
      cheapest: null,
      mostExpensive: null,
      differencePerTicketInr: 0,
      differenceGroupInr: 0,
      isTie: false,
    };
  }

  const options: GroupFeeOption[] = [];
  for (const entries of Object.values(showtimesByCinema)) {
    for (const entry of entries) {
      const entryIsDemo = entry.sourceMeta?.isDemo ?? entry.cinema.isDemo;
      if (
        entryIsDemo &&
        entry.movie.id === movieId &&
        entry.slot.period === period &&
        typeof entry.slot.basePriceInr === 'number' &&
        Number.isFinite(entry.slot.basePriceInr) &&
        typeof entry.slot.convenienceFeeInr === 'number' &&
        Number.isFinite(entry.slot.convenienceFeeInr) &&
        typeof entry.slot.finalPayableInr === 'number' &&
        Number.isFinite(entry.slot.finalPayableInr)
      ) {
        options.push({
          entry,
          pricing: calculateGroupDemoPricing(
            entry.slot.basePriceInr,
            entry.slot.convenienceFeeInr,
            safeQuantity
          ),
        });
      }
    }
  }

  if (options.length === 0) {
    return {
      status: 'empty',
      quantity: safeQuantity,
      optionCount: 0,
      cheapest: null,
      mostExpensive: null,
      differencePerTicketInr: 0,
      differenceGroupInr: 0,
      isTie: false,
    };
  }

  const cheapest = [...options].sort((a, b) => {
    const priceDiff = a.pricing.finalPayableTotalInr - b.pricing.finalPayableTotalInr;
    if (priceDiff !== 0) return priceDiff;
    const distDiff = a.entry.cinema.distanceKm - b.entry.cinema.distanceKm;
    if (distDiff !== 0) return distDiff;
    return a.entry.cinema.name.localeCompare(b.entry.cinema.name);
  })[0];

  const mostExpensive = [...options].sort((a, b) => {
    const priceDiff = b.pricing.finalPayableTotalInr - a.pricing.finalPayableTotalInr;
    if (priceDiff !== 0) return priceDiff;
    const feeDiff = b.pricing.convenienceFeeTotalInr - a.pricing.convenienceFeeTotalInr;
    if (feeDiff !== 0) return feeDiff;
    return a.entry.cinema.name.localeCompare(b.entry.cinema.name);
  })[0];

  const differencePerTicketInr = Math.max(
    0,
    mostExpensive.pricing.perTicket.finalPayableInr -
      cheapest.pricing.perTicket.finalPayableInr
  );
  const differenceGroupInr = Math.max(
    0,
    mostExpensive.pricing.finalPayableTotalInr - cheapest.pricing.finalPayableTotalInr
  );

  return {
    status: 'ok',
    quantity: safeQuantity,
    optionCount: options.length,
    cheapest,
    mostExpensive,
    differencePerTicketInr,
    differenceGroupInr,
    isTie: cheapest.entry.key === mostExpensive.entry.key || differenceGroupInr === 0,
  };
}
