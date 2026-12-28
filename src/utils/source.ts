import type { ShowtimeSlot, SourceMeta } from '../types/cinecompare';

const IST_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const DEMO_PROVIDER_NAME = 'CineCompare Illustrative Demo Dataset';

/**
 * Strictly validates that an external URL uses HTTPS with a non-empty hostname.
 * Rejects empty strings, malformed URLs, http:, javascript:, and data: schemes.
 */
export function sanitizeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Formats an ISO timestamp in IST (`Asia/Kolkata`) for transparent freshness display.
 * Returns null when the input is absent or unparseable.
 */
export function formatFetchedAt(iso?: string | null): string | null {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return `${IST_TIMESTAMP_FORMATTER.format(new Date(ms))} IST`;
}

/**
 * Fail-safe `isDemo` resolver:
 * 1. Trusts `sourceMeta.isDemo` when present.
 * 2. Else trusts explicit `isDemo` boolean.
 * 3. Else returns `false` (never applies demo GST to an untagged record).
 *
 * For legacy v1 localStorage migration ONLY, callers may check
 * `hasProviderIndicators(slot)` to avoid misclassifying untagged provider data.
 */
export function hasProviderIndicators(
  slot?: Partial<Pick<ShowtimeSlot, 'providerName' | 'pricingCompleteness' | 'pricingDetails'>> | null
): boolean {
  if (!slot || typeof slot !== 'object') return false;
  if (slot.pricingDetails && typeof slot.pricingDetails === 'object') return true;
  if (slot.pricingCompleteness === 'base_only' || slot.pricingCompleteness === 'none') {
    return true;
  }
  if (
    typeof slot.providerName === 'string' &&
    slot.providerName.trim() !== '' &&
    slot.providerName.trim() !== DEMO_PROVIDER_NAME
  ) {
    return true;
  }
  return false;
}

export function resolveIsDemo(input: {
  isDemo?: boolean;
  sourceMeta?: Pick<SourceMeta, 'isDemo'> | null;
  slot?: Partial<Pick<ShowtimeSlot, 'providerName' | 'pricingCompleteness' | 'pricingDetails'>> | null;
}): boolean {
  if (typeof input.sourceMeta?.isDemo === 'boolean') return input.sourceMeta.isDemo;
  if (typeof input.isDemo === 'boolean') return input.isDemo;
  if (hasProviderIndicators(input.slot)) return false;
  return false;
}
