import pg from 'pg';

const { Pool } = pg;

export const ALLOWED_DATA_SCOPES = new Set(['demo', 'provider']);

/**
 * Resolves the active server-side database data scope.
 * Never mixes 'demo' and 'provider' rows.
 */
export function resolveDbDataScope(rawScope = process.env.CINECOMPARE_DB_DATA_SCOPE) {
  const normalized = (rawScope ?? 'demo').trim().toLowerCase();
  if (!ALLOWED_DATA_SCOPES.has(normalized)) {
    throw new Error(
      `Invalid CINECOMPARE_DB_DATA_SCOPE "${rawScope}". Expected "demo" or "provider".`
    );
  }
  return normalized;
}

export function resolveStaleAfterMinutes(raw = process.env.CINECOMPARE_STALE_AFTER_MINUTES) {
  if (!raw) return 360;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 360;
}

/**
 * Detects whether a PostgreSQL connection string targets a remote host so TLS
 * can be enforced unless explicitly disabled via query parameter.
 */
export function shouldUseSsl(connectionString) {
  try {
    const parsed = new URL(connectionString);
    const sslmode = parsed.searchParams.get('sslmode');
    if (sslmode === 'disable') return false;
    if (sslmode && sslmode !== 'disable') return { rejectUnauthorized: true };
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return isLocal ? false : { rejectUnauthorized: true };
  } catch {
    // Fail closed if the connection string cannot be parsed cleanly.
    return { rejectUnauthorized: true };
  }
}

/**
 * Creates a server-only PostgreSQL connection pool from DATABASE_URL.
 * Never logs or exposes credentials.
 */
export function createDbPool(options = {}) {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString || !connectionString.trim()) {
    throw new Error(
      'DATABASE_URL is not configured. Database mode is optional and server-only.'
    );
  }

  return new Pool({
    connectionString,
    ssl: options.ssl !== undefined ? options.ssl : shouldUseSsl(connectionString),
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5000,
  });
}

/**
 * Returns a redacted host/database label safe for logs and health checks.
 */
export function describeDbTarget(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) return null;
  try {
    const parsed = new URL(connectionString);
    return {
      host: parsed.hostname,
      port: parsed.port || '5432',
      database: parsed.pathname.replace(/^\//, '') || '(default)',
    };
  } catch {
    return { host: '(configured)', port: '', database: '' };
  }
}
