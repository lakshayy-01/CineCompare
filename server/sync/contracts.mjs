export const PRICING_COMPLETENESS_VALUES = new Set(['full', 'base_only', 'none']);
export const SCHEDULE_STATUS_VALUES = new Set([
  'scheduled',
  'cancelled',
  'expired',
  'removed_from_feed',
]);
export const CANONICAL_FORMATS = new Set([
  '2D',
  'IMAX',
  'Dolby Atmos',
  '4DX',
  'Laser',
  'Gold Class',
]);
export const SHOWTIME_PERIODS = new Set(['Morning', 'Matinee', 'Evening', 'Night']);
export const SEAT_TIERS = new Set(['Classic', 'Prime', 'Executive', 'Recliner']);
export const AVAILABILITY_VALUES = new Set(['available', 'filling_fast', 'limited']);
export const DATA_SOURCES = new Set(['demo', 'provider']);

/**
 * Validates that an authorized partner booking/redirect URL uses strict HTTPS.
 * Returns null for empty, malformed, or non-HTTPS URLs (e.g. javascript:, http:).
 */
export function sanitizeBookingUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Redacts credentials, tokens, API keys, passwords, and connection strings from
 * error messages before logging or persisting in sync_runs.error_summary.
 */
export function sanitizeErrorMessage(rawMessage) {
  const text = String(rawMessage ?? 'Unknown sync error').slice(0, 600);
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
    .replace(/bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*['"]?)[^\s'",;]+/gi, '$1[REDACTED]');
}

/**
 * Classifies whether a connector error is transient (safe to retry with backoff)
 * or permanent (fail fast, e.g., auth/config/validation errors).
 */
export function isRetryableError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  const name = String(err.name ?? '');
  if (name === 'AbortError' || name === 'ValidationError') return false;
  const status = Number(err.status ?? err.statusCode);
  if (Number.isFinite(status)) {
    if (status === 429 || status === 408 || status >= 500) return true;
    if (status >= 400 && status < 500) return false;
  }
  const code = String(err.code ?? '');
  return ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', '57P01', '40001'].includes(code);
}

/**
 * Validates a server-side provider connector contract before the sync runner
 * executes any network or database writes.
 */
export function validateConnector(connector) {
  if (!connector || typeof connector !== 'object') {
    throw new Error('Provider connector must be an object.');
  }
  if (typeof connector.providerName !== 'string' || !connector.providerName.trim()) {
    throw new Error('Provider connector requires a non-empty providerName.');
  }
  if (!DATA_SOURCES.has(connector.dataSource)) {
    throw new Error(
      `Provider connector "${connector.providerName}" has invalid dataSource "${connector.dataSource}". Expected "demo" or "provider".`
    );
  }
  if (typeof connector.displayName !== 'string' || !connector.displayName.trim()) {
    throw new Error(`Provider connector "${connector.providerName}" requires a displayName.`);
  }
  if (!connector.capabilities || typeof connector.capabilities !== 'object') {
    throw new Error(`Provider connector "${connector.providerName}" requires a capabilities object.`);
  }
  if (typeof connector.fetchSnapshot !== 'function') {
    throw new Error(`Provider connector "${connector.providerName}" must implement fetchSnapshot({ cursor, signal }).`);
  }
  if (connector.attributionUrl !== undefined && connector.attributionUrl !== null) {
    if (!sanitizeBookingUrl(connector.attributionUrl)) {
      throw new Error(
        `Provider connector "${connector.providerName}" attributionUrl must use HTTPS.`
      );
    }
  }
  if (connector.capabilities.hasShowtimes && !connector.fetchSnapshot) {
    throw new Error('Showtime connectors must expose fetchSnapshot().');
  }
  return true;
}
