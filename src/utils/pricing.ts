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
