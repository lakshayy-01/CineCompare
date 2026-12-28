import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SALT_BYTES = 16;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 256;

const HASH_FORMAT_RE = /^scrypt\$N=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function validatePasswordStrength(password) {
  if (typeof password !== 'string') {
    return { valid: false, reason: 'Password must be a string.' };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`,
    };
  }
  return { valid: true, reason: null };
}

/**
 * Hashes a password with Node.js built-in scrypt and a random 128-bit salt.
 * Output format: scrypt$N=16384,r=8,p=1$<saltBase64>$<hashBase64>
 */
export async function hashPassword(password) {
  const check = validatePasswordStrength(password);
  if (!check.valid) {
    throw new TypeError(check.reason);
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/**
 * Verifies a password against a stored scrypt PHC string using constant-time comparison.
 */
export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  if (typeof storedHash !== 'string') return false;
  const match = storedHash.match(HASH_FORMAT_RE);
  if (!match) return false;

  const N = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);
  // Bound work-factor parameters to avoid DoS from malformed/tampered hash strings.
  if (N < 1024 || N > 65536 || (N & (N - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) {
    return false;
  }

  let salt;
  let expected;
  try {
    salt = Buffer.from(match[4], 'base64');
    expected = Buffer.from(match[5], 'base64');
  } catch {
    return false;
  }
  if (salt.length < 8 || expected.length !== SCRYPT_KEYLEN) return false;

  try {
    const actual = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Precomputed dummy scrypt hash used to keep unknown-email verification timing comparable.
const DUMMY_SALT_B64 = Buffer.from('cinecompare_dummy_salt_v1').subarray(0, SALT_BYTES).toString('base64');
const DUMMY_HASH_B64 = Buffer.alloc(SCRYPT_KEYLEN, 0x5a).toString('base64');
const DUMMY_SCRYPT_HASH = `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${DUMMY_SALT_B64}$${DUMMY_HASH_B64}`;

export async function verifyDummyPassword(password) {
  await verifyPassword(typeof password === 'string' ? password : 'dummy-value-only', DUMMY_SCRYPT_HASH);
  return false;
}

/**
 * Generates a 256-bit cryptographically secure opaque session token (base64url).
 * Plaintext tokens must ONLY be returned to the authenticated client once and held in memory.
 */
export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Computes the SHA-256 hex digest of an opaque bearer token for server-side storage.
 */
export function hashOpaqueToken(token) {
  if (typeof token !== 'string' || !token) return '';
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Hashes a client IP with an optional server-only salt so raw IP addresses are not stored.
 */
export function hashClientIp(ip, salt = '') {
  if (!ip || typeof ip !== 'string' || ip === 'unknown') return null;
  return crypto.createHash('sha256').update(`${salt}:${ip}`, 'utf8').digest('hex');
}
