import crypto from 'node:crypto';
import { sanitizeErrorMessage } from '../sync/contracts.mjs';

export const ALLOWED_AUTH_SCHEMES = new Set([
  'none',
  'bearer_env',
  'api_key_header_env',
  'hmac_sha256_env',
]);

/**
 * Only environment variables inside the dedicated server-only partner namespace
 * may be referenced by partner integration configs.
 * This structurally blocks VITE_*, DATABASE_URL, PG*, TMDB_*, CINECOMPARE_AUTH_*,
 * CINECOMPARE_REVIEW_*, NODE_*, PATH, HOME, and other sensitive host variables.
 */
export const PARTNER_SECRET_ENV_RE = /^CINECOMPARE_PARTNER_[A-Z0-9_]{2,64}$/;
export const AUTH_HEADER_NAME_RE = /^[A-Za-z0-9-]{3,64}$/;

const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'cookie',
  'set-cookie',
  'origin',
  'referer',
  'accept',
  'content-type',
  'user-agent',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
]);

export class CredentialConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CredentialConfigError';
    this.code = code;
  }
}

/**
 * Validates that a credential env var reference belongs strictly to the
 * server-only CINECOMPARE_PARTNER_* namespace.
 */
export function validatePartnerCredentialEnvVar(rawName) {
  if (rawName === undefined || rawName === null || rawName === '') return null;
  if (typeof rawName !== 'string') {
    throw new CredentialConfigError(
      'INVALID_CREDENTIAL_ENV_VAR',
      'credentialEnvVar must be a string or null.'
    );
  }
  const trimmed = rawName.trim();
  if (!trimmed) return null;

  if (trimmed.toUpperCase().startsWith('VITE_')) {
    throw new CredentialConfigError(
      'FORBIDDEN_CREDENTIAL_ENV_VAR',
      'Frontend VITE_* environment variables must never hold partner credentials.'
    );
  }

  if (!PARTNER_SECRET_ENV_RE.test(trimmed)) {
    throw new CredentialConfigError(
      'INVALID_CREDENTIAL_ENV_VAR',
      'credentialEnvVar must match ^CINECOMPARE_PARTNER_[A-Z0-9_]{2,64}$.'
    );
  }

  return trimmed;
}

/**
 * Validates custom API key header name (used when authScheme = 'api_key_header_env').
 */
export function validateAuthHeaderName(rawHeader, authScheme) {
  if (authScheme !== 'api_key_header_env') {
    if (rawHeader !== undefined && rawHeader !== null && String(rawHeader).trim() !== '') {
      throw new CredentialConfigError(
        'UNEXPECTED_AUTH_HEADER',
        'authHeaderName is only allowed when authScheme is "api_key_header_env".'
      );
    }
    return null;
  }

  if (typeof rawHeader !== 'string' || !rawHeader.trim()) {
    throw new CredentialConfigError(
      'MISSING_AUTH_HEADER',
      'authHeaderName is required when authScheme is "api_key_header_env".'
    );
  }
  const trimmed = rawHeader.trim();
  if (!AUTH_HEADER_NAME_RE.test(trimmed)) {
    throw new CredentialConfigError(
      'INVALID_AUTH_HEADER',
      'authHeaderName must contain only letters, digits, and hyphens (3-64 chars).'
    );
  }
  if (FORBIDDEN_HEADER_NAMES.has(trimmed.toLowerCase())) {
    throw new CredentialConfigError(
      'FORBIDDEN_AUTH_HEADER',
      `authHeaderName "${trimmed}" is reserved and cannot be used for API keys.`
    );
  }
  return trimmed;
}

/**
 * Strips any known secret values in addition to generic credential pattern redaction.
 */
export function redactPartnerErrorMessage(rawMessage, secretValues = []) {
  let msg = String(rawMessage ?? 'Partner integration error.').slice(0, 600);
  for (const secret of secretValues) {
    if (typeof secret === 'string' && secret.length >= 4) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }
  return sanitizeErrorMessage(msg).slice(0, 600);
}

/**
 * Returns a safe, secret-free readiness snapshot for API responses and logs.
 * NEVER returns secret values or secret lengths/prefixes.
 */
export function inspectPartnerCredentialStatus(config = {}, env = process.env) {
  const authScheme = config.authScheme ?? config.auth_scheme ?? 'none';
  if (!ALLOWED_AUTH_SCHEMES.has(authScheme)) {
    return {
      configured: false,
      authScheme: 'invalid',
      credentialEnvVar: null,
      authHeaderName: null,
      missingEnvVars: [],
      code: 'INVALID_AUTH_SCHEME',
    };
  }

  if (authScheme === 'none') {
    return {
      configured: true,
      authScheme: 'none',
      credentialEnvVar: null,
      authHeaderName: null,
      missingEnvVars: [],
      code: 'NOT_REQUIRED',
    };
  }

  let envVar;
  try {
    envVar = validatePartnerCredentialEnvVar(
      config.credentialEnvVar ?? config.credential_env_var ?? null
    );
  } catch (err) {
    return {
      configured: false,
      authScheme,
      credentialEnvVar: null,
      authHeaderName: null,
      missingEnvVars: [],
      code: err.code ?? 'INVALID_CREDENTIAL_ENV_VAR',
    };
  }

  const headerName = config.authHeaderName ?? config.auth_header_name ?? null;
  if (!envVar) {
    return {
      configured: false,
      authScheme,
      credentialEnvVar: null,
      authHeaderName: headerName,
      missingEnvVars: ['<unset>'],
      code: 'MISSING_CREDENTIAL_ENV_VAR',
    };
  }

  const rawValue = typeof env?.[envVar] === 'string' ? env[envVar].trim() : '';
  if (!rawValue) {
    return {
      configured: false,
      authScheme,
      credentialEnvVar: envVar,
      authHeaderName: headerName,
      missingEnvVars: [envVar],
      code: 'MISSING_ENV_SECRET',
    };
  }

  return {
    configured: true,
    authScheme,
    credentialEnvVar: envVar,
    authHeaderName: headerName,
    missingEnvVars: [],
    code: 'OK',
  };
}

/**
 * Resolves server-side credential material into a closure handle whose JSON
 * serialization never exposes the secret value.
 */
export function resolvePartnerCredentialHandle(config = {}, env = process.env) {
  const status = inspectPartnerCredentialStatus(config, env);
  if (!status.configured) {
    return {
      ok: false,
      status,
      buildHeaders: () => {
        throw new CredentialConfigError(status.code, 'Partner credentials are not configured.');
      },
      redact: (msg) => redactPartnerErrorMessage(msg),
    };
  }

  if (status.authScheme === 'none') {
    return {
      ok: true,
      status,
      buildHeaders: () => ({}),
      redact: (msg) => redactPartnerErrorMessage(msg),
    };
  }

  const envVar = status.credentialEnvVar;
  const headerName = status.authHeaderName;
  const secretValue = String(env[envVar]).trim();

  return {
    ok: true,
    status,
    buildHeaders({ payload = '', timestamp = null } = {}) {
      if (status.authScheme === 'bearer_env') {
        return { Authorization: `Bearer ${secretValue}` };
      }
      if (status.authScheme === 'api_key_header_env') {
        return { [headerName]: secretValue };
      }
      if (status.authScheme === 'hmac_sha256_env') {
        const ts = timestamp ?? String(Math.floor(Date.now() / 1000));
        const signature = crypto
          .createHmac('sha256', secretValue)
          .update(`${ts}.${payload}`)
          .digest('hex');
        return {
          'X-CineCompare-Timestamp': ts,
          'X-CineCompare-Signature': `sha256=${signature}`,
        };
      }
      throw new CredentialConfigError('INVALID_AUTH_SCHEME', 'Unsupported auth scheme.');
    },
    redact(msg) {
      return redactPartnerErrorMessage(msg, [secretValue]);
    },
  };
}
