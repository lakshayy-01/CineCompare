import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import { redactPartnerErrorMessage } from './credentials.mjs';

export const ALLOWED_OUTBOUND_METHODS = new Set(['GET', 'POST', 'HEAD']);
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_ALLOWED_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_REQUEST_BYTES = 64 * 1024; // 64 KiB
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 30_000;

const BLOCKED_REQUEST_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
  'cookie',
  'origin',
  'referer',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
]);

const CRLF_RE = /[\r\n\0]/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;

export class PartnerHttpError extends Error {
  constructor(code, message, { status = null, retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'PartnerHttpError';
    this.code = code;
    this.status = status;
    this.retryable = Boolean(retryable);
    if (cause) this.cause = cause;
  }
}

export function isBlockedHostname(rawHost) {
  const host = String(rawHost ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  );
}

export function isBlockedIpv4(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // unspecified, RFC1918, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6Hextets(rawIp) {
  let ip = String(rawIp).toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.includes('%')) return null; // reject zone IDs

  // Convert trailing dotted-quad IPv4 portion into two hextets if present
  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = ip.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return null;
    const octets = v4Part.split('.').map(Number);
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${h1}:${h2}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  const full = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;
  const nums = full.map((h) => parseInt(h, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function hextetsToIpv4(h1, h2) {
  return `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
}

export function isBlockedIpv6(rawIp) {
  const ip = String(rawIp).toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.includes('%')) return true;
  const h = expandIpv6Hextets(ip);
  if (!h) return true;

  // :: or ::1
  const first7Zero = h.slice(0, 7).every((n) => n === 0);
  if (first7Zero && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d) & IPv4-compatible (::a.b.c.d)
  if (h.slice(0, 5).every((n) => n === 0) && (h[5] === 0xffff || h[5] === 0)) {
    return isBlockedIpv4(hextetsToIpv4(h[6], h[7]));
  }
  // IPv4-translated / SIIT (::ffff:0:a.b.c.d)
  if (h.slice(0, 4).every((n) => n === 0) && h[4] === 0xffff && h[5] === 0) {
    return isBlockedIpv4(hextetsToIpv4(h[6], h[7]));
  }
  // Discard-only prefix (100::/64, RFC 6666)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  // NAT64 well-known prefix (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isBlockedIpv4(hextetsToIpv4(h[6], h[7]));
    }
    if (h[2] === 0x0001) return true;
  }
  // 6to4 (2002::/16) embedding an IPv4 address
  if (h[0] === 0x2002) {
    return isBlockedIpv4(hextetsToIpv4(h[1], h[2]));
  }
  // Teredo (2001:0000::/32)
  if (h[0] === 0x2001 && h[1] === 0x0000) return true;
  // ORCHID (2001:10::/28), ORCHIDv2 (2001:20::/28), Drone Remote ID (2001:30::/28)
  if (h[0] === 0x2001 && (h[1] & 0xfff0) >= 0x0010 && (h[1] & 0xfff0) <= 0x0030) return true;
  // Documentation prefix (2001:db8::/32)
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
  // ULA (fc00::/7)
  if ((h[0] & 0xfe00) === 0xfc00) return true;
  // Link-local (fe80::/10)
  if ((h[0] & 0xffc0) === 0xfe80) return true;
  // Deprecated site-local (fec0::/10)
  if ((h[0] & 0xffc0) === 0xfec0) return true;
  // Multicast (ff00::/8)
  if ((h[0] & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedIpAddress(rawIp) {
  const ip = String(rawIp ?? '').trim().replace(/^\[|\]$/g, '');
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true;
}

function clampBoundedInt(raw, min, max, fallback) {
  const num = Number(raw);
  if (!Number.isSafeInteger(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function normalizePathPrefix(pathname) {
  const clean = pathname || '/';
  return clean.endsWith('/') ? clean : `${clean}/`;
}

const MAX_PATH_DECODE_PASSES = 8;

/**
 * Validates a URL path (raw or resolved) against single, double, and repeatedly
 * nested percent-encoded traversal (`..`), encoded slash/backslash separators,
 * malformed percent-encoding, excessive encoding depth, and decoded control chars.
 */
export function assertSafeEncodedPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return;

  if (CRLF_RE.test(rawPath)) {
    throw new PartnerHttpError('INVALID_REQUEST_URL', 'Request path contains forbidden control characters.');
  }
  if (rawPath.includes('\\')) {
    throw new PartnerHttpError('PATH_TRAVERSAL_BLOCKED', 'Request path must not contain backslashes.');
  }

  // Check every raw '/'-delimited segment so encoded '/' or '\' cannot hide inside a segment
  const rawSegments = rawPath.split('/');
  for (const rawSeg of rawSegments) {
    let current = rawSeg;
    for (let pass = 0; pass <= MAX_PATH_DECODE_PASSES; pass += 1) {
      if (CRLF_RE.test(current)) {
        throw new PartnerHttpError(
          'INVALID_REQUEST_URL',
          'Request path contains forbidden control characters after decoding.'
        );
      }
      if (current === '..') {
        throw new PartnerHttpError(
          'PATH_TRAVERSAL_BLOCKED',
          'Request path must not contain directory traversal segments.'
        );
      }
      if (current.includes('/') || current.includes('\\')) {
        throw new PartnerHttpError(
          'PATH_TRAVERSAL_BLOCKED',
          'Request path must not contain encoded slash or backslash separators.'
        );
      }
      if (!current.includes('%')) break;

      if (pass === MAX_PATH_DECODE_PASSES) {
        throw new PartnerHttpError(
          'INVALID_REQUEST_URL',
          'Request path exceeds maximum allowed percent-encoding depth.'
        );
      }

      let next;
      try {
        next = decodeURIComponent(current);
      } catch {
        throw new PartnerHttpError(
          'INVALID_REQUEST_URL',
          'Request path has invalid or malformed percent-encoding.'
        );
      }
      if (next === current) {
        // Literal '%' not part of a valid escape sequence (e.g. shouldn't happen with decodeURIComponent)
        break;
      }
      current = next;
    }
  }
}

/**
 * Resolves a request target strictly inside the configured HTTPS baseUrl origin
 * and path prefix, blocking traversal (`..`), protocol downgrades, and embedded creds.
 */
export function resolvePinnedPartnerUrl(baseUrl, relativePath = '') {
  const rawBase = String(baseUrl ?? '').trim();
  let base;
  try {
    base = new URL(rawBase);
  } catch {
    throw new PartnerHttpError('INVALID_BASE_URL', 'Partner baseUrl is invalid.');
  }
  if (base.protocol !== 'https:' || base.username || base.password) {
    throw new PartnerHttpError('INVALID_BASE_URL', 'Partner baseUrl must be credential-free HTTPS.');
  }
  if (isBlockedHostname(base.hostname)) {
    throw new PartnerHttpError('SSRF_BLOCKED_HOST', 'Partner baseUrl hostname is not permitted.');
  }
  const bareBaseHost = base.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareBaseHost) && isBlockedIpAddress(bareBaseHost)) {
    throw new PartnerHttpError('SSRF_BLOCKED_IP', 'Partner baseUrl IP address is not permitted.');
  }

  // Validate both raw (pre-URL-normalization) and normalized baseUrl pathnames
  // so single/double/repeated traversal cannot slip through even when relativePath === ''.
  const rawBasePathMatch = rawBase.match(/^https:\/\/[^/?#]+([^?#]*)/i);
  if (rawBasePathMatch?.[1]) {
    assertSafeEncodedPath(rawBasePathMatch[1]);
  }
  assertSafeEncodedPath(base.pathname);

  const rel = typeof relativePath === 'string' ? relativePath.trim() : '';
  if (!rel) return base;
  if (CRLF_RE.test(rel)) {
    throw new PartnerHttpError('INVALID_REQUEST_URL', 'Request path contains forbidden control characters.');
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel) || rel.startsWith('//')) {
    throw new PartnerHttpError(
      'CROSS_ORIGIN_BLOCKED',
      'Request path must be relative to the configured partner baseUrl.'
    );
  }
  const relPathOnly = rel.split('?')[0].split('#')[0];
  assertSafeEncodedPath(relPathOnly);

  const baseNormalized = new URL(base.toString());
  if (!baseNormalized.pathname.endsWith('/')) {
    baseNormalized.pathname = `${baseNormalized.pathname}/`;
  }
  const stripped = rel.replace(/^\/+/, '');
  const target = new URL(stripped, baseNormalized);

  assertSafeEncodedPath(target.pathname);

  if (target.origin !== base.origin || target.protocol !== 'https:') {
    throw new PartnerHttpError('CROSS_ORIGIN_BLOCKED', 'Request resolved outside partner origin.');
  }
  if (target.username || target.password || target.hash) {
    throw new PartnerHttpError('INVALID_REQUEST_URL', 'Credentials and fragments are not permitted.');
  }
  const basePrefix = normalizePathPrefix(base.pathname);
  const targetPath = target.pathname;
  if (targetPath !== base.pathname && !targetPath.startsWith(basePrefix)) {
    throw new PartnerHttpError(
      'PATH_TRAVERSAL_BLOCKED',
      'Request path escaped the configured partner baseUrl path prefix.'
    );
  }
  return target;
}

/**
 * Performs DNS resolution once and verifies EVERY returned address is public/global.
 * Returns the pinned address record for `https.request` custom lookup to block DNS rebinding.
 */
async function resolveAndPinPublicAddress(hostname, dnsLookupFn) {
  const bare = String(hostname).toLowerCase().replace(/^\[|\]$/g, '');
  if (isBlockedHostname(bare)) {
    throw new PartnerHttpError('SSRF_BLOCKED_HOST', 'Partner hostname is blocked.');
  }

  const ipVersion = isIP(bare);
  if (ipVersion !== 0) {
    if (isBlockedIpAddress(bare)) {
      throw new PartnerHttpError('SSRF_BLOCKED_IP', 'Partner IP literal is blocked.');
    }
    return { address: bare, family: ipVersion };
  }

  let records;
  try {
    records = await dnsLookupFn(bare, { all: true, verbatim: true });
  } catch (err) {
    throw new PartnerHttpError('DNS_RESOLUTION_FAILED', 'Unable to resolve partner hostname.', {
      retryable: true,
      cause: err,
    });
  }

  const list = Array.isArray(records) ? records : records ? [records] : [];
  if (list.length === 0) {
    throw new PartnerHttpError('DNS_RESOLUTION_FAILED', 'Partner hostname returned no addresses.', {
      retryable: true,
    });
  }

  for (const rec of list) {
    if (!rec?.address || isBlockedIpAddress(rec.address)) {
      throw new PartnerHttpError(
        'SSRF_DNS_REBINDING_BLOCKED',
        'Partner hostname resolved to a disallowed internal or reserved IP address.'
      );
    }
  }

  const primary = list[0];
  return {
    address: primary.address,
    family: primary.family || isIP(primary.address),
  };
}

function sanitizeOutgoingHeaders(rawHeaders = {}) {
  const clean = {};
  for (const [rawKey, rawVal] of Object.entries(rawHeaders)) {
    const key = String(rawKey).trim();
    if (!HEADER_NAME_RE.test(key) || CRLF_RE.test(key)) {
      throw new PartnerHttpError('INVALID_REQUEST_HEADER', `Invalid request header name "${key}".`);
    }
    const lower = key.toLowerCase();
    if (BLOCKED_REQUEST_HEADERS.has(lower)) {
      throw new PartnerHttpError(
        'FORBIDDEN_REQUEST_HEADER',
        `Header "${key}" cannot be overridden on outbound partner requests.`
      );
    }
    if (rawVal === undefined || rawVal === null) continue;
    const val = String(rawVal);
    if (CRLF_RE.test(val)) {
      throw new PartnerHttpError('INVALID_REQUEST_HEADER', `Header "${key}" contains control characters.`);
    }
    clean[key] = val;
  }
  return clean;
}

function classifyHttpStatus(statusCode) {
  if (statusCode === 401 || statusCode === 403) {
    return { code: statusCode === 401 ? 'PARTNER_AUTH_FAILED' : 'PARTNER_FORBIDDEN', retryable: false };
  }
  if (statusCode === 404) return { code: 'PARTNER_NOT_FOUND', retryable: false };
  if (statusCode === 408) return { code: 'PARTNER_TIMEOUT', retryable: true };
  if (statusCode === 429) return { code: 'PARTNER_RATE_LIMITED', retryable: true };
  if (statusCode >= 500) return { code: 'PARTNER_UPSTREAM_ERROR', retryable: true };
  return { code: 'PARTNER_HTTP_ERROR', retryable: false };
}

function defaultNodeHttpsTransport({
  url,
  method,
  headers,
  bodyBuffer,
  pinnedAddress,
  timeoutMs,
  maxResponseBytes,
  signal,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    let activeRes = null;
    const chunks = [];

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };

    const bareHost = url.hostname.replace(/^\[|\]$/g, '');
    const req = https.request(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        // RFC 6066 forbids IP literals inside TLS SNI servername
        servername: isIP(bareHost) ? undefined : bareHost,
        rejectUnauthorized: true,
        autoSelectFamily: false,
        // Pin directly to the pre-validated IP and support both options.all === true/false
        lookup: (_host, opts, cb) => {
          if (opts && opts.all) {
            cb(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
          } else {
            cb(null, pinnedAddress.address, pinnedAddress.family);
          }
        },
        timeout: timeoutMs,
      },
      (res) => {
        activeRes = res;
        const statusCode = res.statusCode ?? 0;
        const contentLengthHeader = res.headers?.['content-length'];
        if (contentLengthHeader !== undefined) {
          const declared = Number(contentLengthHeader);
          if (Number.isFinite(declared) && declared > maxResponseBytes) {
            res.destroy();
            req.destroy();
            finishError(
              new PartnerHttpError(
                'RESPONSE_TOO_LARGE',
                `Partner response Content-Length (${declared} bytes) exceeds limit (${maxResponseBytes} bytes).`,
                { status: statusCode, retryable: false }
              )
            );
            return;
          }
        }

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > maxResponseBytes) {
            res.destroy();
            req.destroy();
            finishError(
              new PartnerHttpError(
                'RESPONSE_TOO_LARGE',
                `Partner response exceeded maximum allowed size (${maxResponseBytes} bytes).`,
                { status: statusCode, retryable: false }
              )
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(overallTimer);
          signal?.removeEventListener('abort', onAbort);
          resolve({
            statusCode,
            headers: res.headers ?? {},
            body: Buffer.concat(chunks),
          });
        });

        res.on('error', (err) => {
          finishError(
            new PartnerHttpError('RESPONSE_READ_ERROR', 'Failed while reading partner response.', {
              retryable: true,
              cause: err,
            })
          );
        });
      }
    );

    const onAbort = () => {
      activeRes?.destroy();
      req.destroy();
      const err = new Error('Partner HTTP request was aborted.');
      err.name = 'AbortError';
      finishError(err);
    };

    const overallTimer = setTimeout(() => {
      activeRes?.destroy();
      req.destroy();
      finishError(
        new PartnerHttpError(
          'PARTNER_TIMEOUT',
          `Partner request timed out after ${timeoutMs}ms.`,
          { retryable: true }
        )
      );
    }, timeoutMs);

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      req.destroy();
      finishError(
        new PartnerHttpError(
          'PARTNER_TIMEOUT',
          `Partner connection timed out after ${timeoutMs}ms.`,
          { retryable: true }
        )
      );
    });

    req.on('error', (err) => {
      const code = err?.code;
      const isTls = typeof code === 'string' && /CERT|TLS|SSL|HOSTNAME/i.test(code);
      finishError(
        new PartnerHttpError(
          isTls ? 'TLS_VERIFICATION_FAILED' : 'NETWORK_ERROR',
          err?.message ?? 'Partner outbound HTTPS request failed.',
          { retryable: !isTls, cause: err }
        )
      );
    });

    if (bodyBuffer && bodyBuffer.length > 0) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

/**
 * Creates a hardened, server-only HTTPS client bound to one partner baseUrl.
 *
 * Security guarantees:
 * - HTTPS-only, strict same-origin + path-prefix enforcement.
 * - Single-shot DNS resolution with full IPv4/IPv6 SSRF validation and pinned connect IP
 *   (defeats DNS rebinding / TOCTOU while keeping TLS SNI + rejectUnauthorized:true).
 * - Blocks all 3xx redirects (prevents open-redirect SSRF & credential forwarding).
 * - Bounded timeouts, AbortSignal support, request & streamed response byte caps.
 * - Redacts resolved credentials from every error message.
 */
export function createPartnerHttpClient({
  baseUrl,
  credentialHandle = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES,
  dnsLookup = (host, opts) => dns.lookup(host, opts),
  transportFn = defaultNodeHttpsTransport,
  userAgent = 'CineCompare-PartnerSync/1.0',
} = {}) {
  const safeTimeoutMs = clampBoundedInt(timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const safeMaxResponseBytes = clampBoundedInt(
    maxResponseBytes,
    1024,
    MAX_ALLOWED_RESPONSE_BYTES,
    DEFAULT_MAX_RESPONSE_BYTES
  );
  const safeMaxRequestBytes = clampBoundedInt(
    maxRequestBytes,
    1024,
    1024 * 1024,
    DEFAULT_MAX_REQUEST_BYTES
  );

  // Validate baseUrl eagerly so invalid configs fail before any outbound call.
  resolvePinnedPartnerUrl(baseUrl, '');

  const redact = (msg) =>
    credentialHandle && typeof credentialHandle.redact === 'function'
      ? credentialHandle.redact(msg)
      : redactPartnerErrorMessage(msg);

  async function request({
    method = 'GET',
    path = '',
    headers = {},
    body = undefined,
    expectJson = true,
    signal = undefined,
  } = {}) {
    const upperMethod = String(method).toUpperCase();
    if (!ALLOWED_OUTBOUND_METHODS.has(upperMethod)) {
      throw new PartnerHttpError(
        'INVALID_REQUEST_METHOD',
        `HTTP method "${upperMethod}" is not allowed on outbound partner requests.`
      );
    }

    if (signal?.aborted) {
      const err = new Error('Partner HTTP request was aborted.');
      err.name = 'AbortError';
      throw err;
    }

    const url = resolvePinnedPartnerUrl(baseUrl, path);
    const pinnedAddress = await resolveAndPinPublicAddress(url.hostname, dnsLookup);

    let bodyBuffer = null;
    if (body !== undefined && body !== null) {
      if (upperMethod === 'GET' || upperMethod === 'HEAD') {
        throw new PartnerHttpError(
          'INVALID_REQUEST_BODY',
          `Request body is not allowed for ${upperMethod} requests.`
        );
      }
      const rawText = typeof body === 'string' ? body : JSON.stringify(body);
      bodyBuffer = Buffer.from(rawText, 'utf8');
      if (bodyBuffer.length > safeMaxRequestBytes) {
        throw new PartnerHttpError(
          'REQUEST_TOO_LARGE',
          `Request payload (${bodyBuffer.length} bytes) exceeds limit (${safeMaxRequestBytes} bytes).`
        );
      }
    }

    const authHeaders =
      credentialHandle && typeof credentialHandle.buildHeaders === 'function'
        ? credentialHandle.buildHeaders({
            payload: bodyBuffer ? bodyBuffer.toString('utf8') : '',
          })
        : {};

    const cleanAuthHeaders = sanitizeOutgoingHeaders(authHeaders);
    const cleanCallerHeaders = sanitizeOutgoingHeaders(headers);
    const authHeaderKeysLower = new Set(Object.keys(cleanAuthHeaders).map((k) => k.toLowerCase()));
    for (const callerKey of Object.keys(cleanCallerHeaders)) {
      if (authHeaderKeysLower.has(callerKey.toLowerCase())) {
        throw new PartnerHttpError(
          'FORBIDDEN_REQUEST_HEADER',
          `Caller header "${callerKey}" cannot override partner authentication headers.`
        );
      }
    }

    const finalHeaders = {
      Accept: expectJson ? 'application/json' : '*/*',
      'User-Agent': userAgent,
      ...cleanCallerHeaders,
      ...cleanAuthHeaders,
    };
    if (bodyBuffer) {
      if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        finalHeaders['Content-Type'] = 'application/json';
      }
      finalHeaders['Content-Length'] = String(bodyBuffer.length);
    }

    let rawRes;
    try {
      rawRes = await transportFn({
        url,
        method: upperMethod,
        headers: finalHeaders,
        bodyBuffer,
        pinnedAddress,
        timeoutMs: safeTimeoutMs,
        maxResponseBytes: safeMaxResponseBytes,
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      if (err instanceof PartnerHttpError) {
        throw new PartnerHttpError(err.code, redact(err.message), {
          status: err.status,
          retryable: err.retryable,
          cause: err.cause,
        });
      }
      throw new PartnerHttpError('NETWORK_ERROR', redact(err?.message ?? 'Partner HTTP call failed.'), {
        retryable: true,
        cause: err,
      });
    }

    const statusCode = Number(rawRes?.statusCode ?? 0);
    const resHeaders = rawRes?.headers ?? {};
    const bodyBuf = Buffer.isBuffer(rawRes?.body)
      ? rawRes.body
      : Buffer.from(String(rawRes?.body ?? ''), 'utf8');

    if (bodyBuf.length > safeMaxResponseBytes) {
      throw new PartnerHttpError(
        'RESPONSE_TOO_LARGE',
        `Partner response exceeded maximum allowed size (${safeMaxResponseBytes} bytes).`,
        { status: statusCode, retryable: false }
      );
    }

    // Never follow HTTP redirects automatically (prevents SSRF redirect & header leakage).
    if (statusCode >= 300 && statusCode < 400) {
      throw new PartnerHttpError(
        'REDIRECT_BLOCKED',
        `Partner endpoint returned redirect status ${statusCode}; redirects are blocked for security.`,
        { status: statusCode, retryable: false }
      );
    }

    if (statusCode < 200 || statusCode >= 300) {
      const classified = classifyHttpStatus(statusCode);
      const previewText = bodyBuf.toString('utf8').slice(0, 240);
      throw new PartnerHttpError(
        classified.code,
        redact(`Partner HTTP ${statusCode}: ${previewText || 'Request failed.'}`),
        { status: statusCode, retryable: classified.retryable }
      );
    }

    const text = bodyBuf.toString('utf8');
    let json = null;
    if (expectJson && upperMethod !== 'HEAD' && text.length > 0) {
      const contentType = String(resHeaders['content-type'] ?? resHeaders['Content-Type'] ?? '')
        .trim()
        .toLowerCase();
      if (contentType && !contentType.includes('json')) {
        throw new PartnerHttpError(
          'INVALID_CONTENT_TYPE',
          redact(`Expected JSON response from partner, got "${contentType.slice(0, 80)}".`),
          { status: statusCode, retryable: false }
        );
      }
      try {
        json = JSON.parse(text);
      } catch {
        throw new PartnerHttpError(
          'INVALID_JSON_RESPONSE',
          'Partner returned malformed JSON response.',
          { status: statusCode, retryable: false }
        );
      }
    }

    return {
      ok: true,
      statusCode,
      headers: resHeaders,
      text,
      json,
      pinnedIp: pinnedAddress.address,
    };
  }

  return Object.freeze({
    request,
    timeoutMs: safeTimeoutMs,
    maxResponseBytes: safeMaxResponseBytes,
    maxRequestBytes: safeMaxRequestBytes,
  });
}
