import type { PricingCompleteness, ShowtimeSlot } from '../types/cinecompare';

export interface DemoPriceBreakdown {
  basePriceInr: number;
  convenienceFeeInr: number;
  taxesInr: number;
  finalPayableInr: number;
  taxRatePercent: number;
}

export interface GroupDemoPriceBreakdown {
  quantity: number;
  perTicket: DemoPriceBreakdown;
  baseTotalInr: number;
  convenienceFeeTotalInr: number;
  taxesTotalInr: number;
  finalPayableTotalInr: number;
}

export interface ResolvedPriceBreakdown {
  completeness: PricingCompleteness;
  isDemo: boolean;
  currency: string;
  basePriceInr: number | null;
  convenienceFeeInr: number | null;
  taxesInr: number | null;
  finalPayableInr: number | null;
  /** Non-null strictly for illustrative demo pricing (18% demo GST on fee). */
  taxRatePercent: number | null;
  feeSourceNote: string | null;
}

export interface ResolvedGroupPriceBreakdown {
  quantity: number;
  completeness: PricingCompleteness;
  isDemo: boolean;
  perTicket: ResolvedPriceBreakdown;
  baseTotalInr: number | null;
  convenienceFeeTotalInr: number | null;
  taxesTotalInr: number | null;
  finalPayableTotalInr: number | null;
}

export const MIN_TICKET_QUANTITY = 1;
export const MAX_TICKET_QUANTITY = 10;

/**
 * Single source of truth for illustrative demo pricing calculations.
 * Applies a consistent illustrative 18% demo GST on the convenience fee
 * so base + fee + taxes always equals final payable across every screen.
 */
export const DEMO_CONVENIENCE_TAX_RATE = 0.18;

export function clampTicketQuantity(value: number): number {
  if (!Number.isFinite(value)) return MIN_TICKET_QUANTITY;
  return Math.min(MAX_TICKET_QUANTITY, Math.max(MIN_TICKET_QUANTITY, Math.round(value)));
}

export function calculateDemoPricing(
  basePriceInr: number,
  convenienceFeeInr: number
): DemoPriceBreakdown {
  const safeBase = Math.max(0, Math.round(basePriceInr));
  const safeFee = Math.max(0, Math.round(convenienceFeeInr));
  const taxesInr = Math.round(safeFee * DEMO_CONVENIENCE_TAX_RATE);
  const finalPayableInr = safeBase + safeFee + taxesInr;

  return {
    basePriceInr: safeBase,
    convenienceFeeInr: safeFee,
    taxesInr,
    finalPayableInr,
    taxRatePercent: Math.round(DEMO_CONVENIENCE_TAX_RATE * 100),
  };
}

/**
 * Multiplies the exact per-ticket breakdown from `calculateDemoPricing()` so
 * group totals always satisfy:
 *   baseTotal + feeTotal + taxesTotal === finalPayableTotal
 *   finalPayableTotal === perTicket.finalPayableInr * quantity
 */
export function calculateGroupDemoPricing(
  basePriceInr: number,
  convenienceFeeInr: number,
  quantity: number
): GroupDemoPriceBreakdown {
  const safeQuantity = clampTicketQuantity(quantity);
  const perTicket = calculateDemoPricing(basePriceInr, convenienceFeeInr);

  return {
    quantity: safeQuantity,
    perTicket,
    baseTotalInr: perTicket.basePriceInr * safeQuantity,
    convenienceFeeTotalInr: perTicket.convenienceFeeInr * safeQuantity,
    taxesTotalInr: perTicket.taxesInr * safeQuantity,
    finalPayableTotalInr: perTicket.finalPayableInr * safeQuantity,
  };
}

function toOptionalFinitePrice(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Provider-safe pricing resolver used across comparison, summary, and showtime UIs.
 *
 * STRICT HONESTY RULE:
 * - When `isDemo === true`, uses `calculateGroupDemoPricing()` (18% demo GST on fee)
 *   only when base & fee are present.
 * - When `isDemo === false`, NEVER applies demo GST or coerces missing fee/tax/final
 *   values to zero. Missing fields remain strictly `null`.
 */
export function resolveSlotPricing(
  slot: Pick<
    ShowtimeSlot,
    | 'basePriceInr'
    | 'convenienceFeeInr'
    | 'taxesInr'
    | 'finalPayableInr'
    | 'pricingCompleteness'
    | 'pricingDetails'
  >,
  quantity: number,
  isDemo: boolean
): ResolvedGroupPriceBreakdown {
  const safeQuantity = clampTicketQuantity(quantity);
  const details = slot.pricingDetails;
  const currency = details?.currency ?? 'INR';
  const feeSourceNote = details?.feeSourceNote ?? null;

  // When `pricingDetails` is explicitly supplied, treat it as authoritative
  // (including explicit nulls) — never fall through to stale top-level fields.
  const base = toOptionalFinitePrice(details ? details.basePriceInr : slot.basePriceInr);
  const fee = toOptionalFinitePrice(details ? details.convenienceFeeInr : slot.convenienceFeeInr);
  const tax = toOptionalFinitePrice(details ? details.taxesInr : slot.taxesInr);
  const final = toOptionalFinitePrice(details ? details.finalPayableInr : slot.finalPayableInr);
  const explicitCompleteness = details?.completeness ?? slot.pricingCompleteness;

  if (isDemo) {
    if (base !== null && fee !== null) {
      const demo = calculateGroupDemoPricing(base, fee, safeQuantity);
      return {
        quantity: safeQuantity,
        completeness: 'full',
        isDemo: true,
        perTicket: {
          completeness: 'full',
          isDemo: true,
          currency,
          basePriceInr: demo.perTicket.basePriceInr,
          convenienceFeeInr: demo.perTicket.convenienceFeeInr,
          taxesInr: demo.perTicket.taxesInr,
          finalPayableInr: demo.perTicket.finalPayableInr,
          taxRatePercent: demo.perTicket.taxRatePercent,
          feeSourceNote,
        },
        baseTotalInr: demo.baseTotalInr,
        convenienceFeeTotalInr: demo.convenienceFeeTotalInr,
        taxesTotalInr: demo.taxesTotalInr,
        finalPayableTotalInr: demo.finalPayableTotalInr,
      };
    }

    const demoCompleteness: PricingCompleteness = base !== null ? 'base_only' : 'none';
    return {
      quantity: safeQuantity,
      completeness: demoCompleteness,
      isDemo: true,
      perTicket: {
        completeness: demoCompleteness,
        isDemo: true,
        currency,
        basePriceInr: base,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        taxRatePercent: null,
        feeSourceNote: feeSourceNote ?? 'Pricing unavailable.',
      },
      baseTotalInr: base !== null ? base * safeQuantity : null,
      convenienceFeeTotalInr: null,
      taxesTotalInr: null,
      finalPayableTotalInr: null,
    };
  }

  // Provider mode: NEVER apply 18% demo GST or invent missing fees/taxes.
  if (base === null) {
    return {
      quantity: safeQuantity,
      completeness: 'none',
      isDemo: false,
      perTicket: {
        completeness: 'none',
        isDemo: false,
        currency,
        basePriceInr: null,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        taxRatePercent: null,
        feeSourceNote: feeSourceNote ?? 'Pricing not provided by source.',
      },
      baseTotalInr: null,
      convenienceFeeTotalInr: null,
      taxesTotalInr: null,
      finalPayableTotalInr: null,
    };
  }

  const hasCompleteProviderBreakdown =
    fee !== null &&
    tax !== null &&
    final !== null &&
    explicitCompleteness !== 'base_only' &&
    explicitCompleteness !== 'none';

  if (!hasCompleteProviderBreakdown) {
    return {
      quantity: safeQuantity,
      completeness: 'base_only',
      isDemo: false,
      perTicket: {
        completeness: 'base_only',
        isDemo: false,
        currency,
        basePriceInr: base,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        taxRatePercent: null,
        feeSourceNote:
          feeSourceNote ?? 'Convenience fee and taxes verified at booking partner.',
      },
      baseTotalInr: base * safeQuantity,
      convenienceFeeTotalInr: null,
      taxesTotalInr: null,
      finalPayableTotalInr: null,
    };
  }

  return {
    quantity: safeQuantity,
    completeness: 'full',
    isDemo: false,
    perTicket: {
      completeness: 'full',
      isDemo: false,
      currency,
      basePriceInr: base,
      convenienceFeeInr: fee,
      taxesInr: tax,
      finalPayableInr: final,
      taxRatePercent: null,
      feeSourceNote,
    },
    baseTotalInr: base * safeQuantity,
    convenienceFeeTotalInr: fee * safeQuantity,
    taxesTotalInr: tax * safeQuantity,
    finalPayableTotalInr: final * safeQuantity,
  };
}
