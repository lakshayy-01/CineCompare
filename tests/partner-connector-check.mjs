/**
 * Automated tests for CineCompare Phase 8B.1: Secure Partner Connector Foundation.
 * Tests outbound HTTPS security (DNS rebinding pinning, IPv4/IPv6 SSRF blocking,
 * same-origin + path-traversal blocking, redirect blocking, header injection guard,
 * request/response byte limits, timeouts, AbortSignal, JSON content-type checks,
 * retry classification, secret redaction), reusable connector interface/registry,
 * runProviderSync() integration, and partner integration service probe integration.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuditLogService } from '../server/auth/auditLog.mjs';
import {
  createPartnerConnectorRegistry,
  createPartnerSyncAdapter,
  executePartnerConnectorProbe,
  validatePartnerConnectorDefinition,
} from '../server/partners/connectorBase.mjs';
import { resolvePartnerCredentialHandle } from '../server/partners/credentials.mjs';
import { createPartnerIntegrationService } from '../server/partners/integrationService.mjs';
import {
  createPartnerHttpClient,
  isBlockedHostname,
  isBlockedIpAddress,
  PartnerHttpError,
  resolvePinnedPartnerUrl,
} from '../server/partners/outboundHttp.mjs';
import { validateConnector } from '../server/sync/contracts.mjs';
import { runProviderSync } from '../server/sync/runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const TEST_ENV_VAR = 'CINECOMPARE_PARTNER_TEST_API_KEY';
const TEST_SECRET = 'SYNTHETIC_PARTNER_SECRET_8B1_DO_NOT_LEAK';
const PUBLIC_IP_1 = '93.184.216.34';
const PUBLIC_IP_2 = '93.184.216.35';
const BASE_URL = 'https://partner-api.example.com/v1';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function assertThrowsCode(fn, expectedCode, label, errors) {
  try {
    fn();
    errors.push(`${label}: expected error code ${expectedCode}, but did not throw`);
  } catch (err) {
    if (err?.code !== expectedCode) {
      errors.push(`${label}: expected code ${expectedCode}, got ${err?.code ?? err?.message}`);
    }
  }
}

async function assertRejectsCode(fn, expectedCode, label, errors) {
  try {
    await fn();
    errors.push(`${label}: expected rejection code ${expectedCode}, but resolved`);
  } catch (err) {
    if (err?.code !== expectedCode) {
      errors.push(`${label}: expected code ${expectedCode}, got ${err?.code ?? err?.message}`);
    }
  }
}

function createInMemoryIntegrationDb() {
  const providerRegistry = [];
  const partnerIntegrations = [];
  const auditLogs = [];

  const exec = async (sql, params = []) => {
    const text = String(sql).trim();
    const nowIso = new Date().toISOString();
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(text)) return { rows: [], rowCount: 0 };
    if (/INSERT INTO admin_audit_logs/i.test(text)) {
      auditLogs.push({ action: params[3], new_state: params[7] ? JSON.parse(params[7]) : null });
      return { rows: [{ id: crypto.randomUUID() }], rowCount: 1 };
    }
    if (/INSERT INTO provider_registry/i.test(text)) {
      if (!providerRegistry.some((p) => p.provider_name === params[0])) {
        providerRegistry.push({
          provider_name: params[0],
          data_source: 'provider',
          is_demo: false,
          display_name: params[1],
          is_enabled: false,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO partner_integrations/i.test(text)) {
      const row = {
        id: crypto.randomUUID(),
        provider_name: params[0],
        display_name: params[1],
        data_source: 'provider',
        is_demo: false,
        cinema_id: params[2],
        city_id: params[3],
        integration_mode: params[4],
        base_url: params[5],
        auth_scheme: params[6],
        credential_env_var: params[7],
        auth_header_name: params[8],
        timeout_ms: params[9],
        max_requests_per_minute: params[10],
        poll_interval_minutes: params[11],
        commercial_agreement_verified: params[12],
        requires_manual_review: true,
        is_enabled: params[13],
        status: params[14],
        last_validated_at: null,
        last_sync_at: null,
        consecutive_failures: 0,
        last_error_code: null,
        last_error_message: null,
        disabled_reason: null,
        created_by_user_id: params[15],
        updated_by_user_id: params[15],
        created_at: nowIso,
        updated_at: nowIso,
      };
      partnerIntegrations.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/FROM partner_integrations/i.test(text) && /WHERE id = \$1/i.test(text)) {
      const row = partnerIntegrations.find((r) => r.id === params[0] && r.data_source === 'provider');
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (/UPDATE partner_integrations[\s\S]*last_validated_at = \$3/i.test(text)) {
      const row = partnerIntegrations.find((r) => r.id === params[0] && r.data_source === 'provider');
      if (!row) return { rows: [], rowCount: 0 };
      Object.assign(row, {
        status: params[1],
        last_validated_at: params[2],
        consecutive_failures: params[3],
        last_error_code: params[4],
        last_error_message: params[5],
        updated_by_user_id: params[6],
        updated_at: nowIso,
      });
      return { rows: [{ ...row }], rowCount: 1 };
    }
    throw new Error(`Unhandled mock SQL: ${text.slice(0, 120)}`);
  };

  return {
    auditLogs,
    pool: {
      query: exec,
      async connect() {
        return { query: exec, release() {} };
      },
      async end() {},
    },
  };
}

function createFakeSyncStore() {
  const registry = new Map();
  const runs = [];
  const showtimes = [];
  let seq = 1;

  return {
    registry,
    runs,
    showtimes,
    async getProviderState(name) {
      return registry.get(name) ?? null;
    },
    async upsertProviderRegistry(connector) {
      const existing = registry.get(connector.providerName);
      registry.set(connector.providerName, {
        provider_name: connector.providerName,
        data_source: connector.dataSource,
        is_enabled: existing?.is_enabled ?? Boolean(connector.isEnabled),
        consecutive_failures: existing?.consecutive_failures ?? 0,
        backoff_until: existing?.backoff_until ?? null,
      });
    },
    async acquireLock() {
      return { async release() {} };
    },
    async startSyncRun({ providerName, dataSource, syncScope }) {
      const id = `run-${seq++}`;
      runs.push({ id, providerName, dataSource, syncScope, status: 'running' });
      return id;
    },
    async applySnapshot({ showtimes: rows }) {
      showtimes.push(...rows);
      return { upserted: rows.length, deactivated: 0, expired: 0 };
    },
    async finishSyncRun({ syncRunId, status, errorSummary, recordsUpserted, errorCount }) {
      const run = runs.find((r) => r.id === syncRunId);
      if (run) {
        Object.assign(run, { status, errorSummary, recordsUpserted, errorCount });
      }
    },
  };
}

async function runTests() {
  const results = [];
  const errors = [];

  // 1. IPv4 / IPv6 / hostname SSRF guards & URL pinning
  {
    assert(isBlockedHostname('localhost') === true, 'localhost blocked', errors);
    assert(isBlockedHostname('api.localhost') === true, 'sub.localhost blocked', errors);
    assert(isBlockedHostname('cinema.local') === true, '.local blocked', errors);
    assert(isBlockedHostname('meta.internal') === true, '.internal blocked', errors);
    assert(isBlockedHostname('box.home.arpa') === true, '.home.arpa blocked', errors);
    assert(isBlockedHostname('partner-api.example.com') === false, 'public host allowed', errors);

    for (const blockedIp of [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.5',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%eth0',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::10.0.0.1',
      '64:ff9b:1::1',
      '2002:7f00:0001::1',
      '2001:0000::1',
      '2001:10::1',
      '2001:20::1',
      '2001:30::1',
      '2001:db8::1',
      '::ffff:0:127.0.0.1',
      '100::1',
      'fec0::1',
    ]) {
      assert(isBlockedIpAddress(blockedIp) === true, `Expected blocked IP: ${blockedIp}`, errors);
    }
    assert(isBlockedIpAddress(PUBLIC_IP_1) === false, 'Public IPv4 allowed', errors);
    assert(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946') === false, 'Public IPv6 allowed', errors);

    const pinned = resolvePinnedPartnerUrl(BASE_URL, 'showtimes?city=gurugram');
    assert(
      pinned.toString() === 'https://partner-api.example.com/v1/showtimes?city=gurugram',
      `Unexpected resolved URL: ${pinned}`,
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, 'https://evil.example.com/steal'),
      'CROSS_ORIGIN_BLOCKED',
      'Absolute cross-origin path',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, '//evil.example.com/steal'),
      'CROSS_ORIGIN_BLOCKED',
      'Protocol-relative URL',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, '../admin/secret'),
      'PATH_TRAVERSAL_BLOCKED',
      'Dot-dot traversal',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, '%2e%2e/admin'),
      'PATH_TRAVERSAL_BLOCKED',
      'Encoded traversal',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, '/showtimes/..%2f..%2fadmin'),
      'PATH_TRAVERSAL_BLOCKED',
      'Encoded slash traversal ..%2f',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl(BASE_URL, 'foo\\..\\..\\admin'),
      'PATH_TRAVERSAL_BLOCKED',
      'Backslash traversal',
      errors
    );
    // Single, double, triple, mixed-case, encoded slash & backslash traversal regression tests
    for (const traversalPath of [
      '/%2e%2e',
      'showtimes/%2e./secret',
      'showtimes/.%2e/secret',
      'showtimes/..%5csecret',
      'showtimes/%2e%2e%5csecret',
      '%252e%252e/admin',
      'showtimes/%252e%252e%252fadmin',
      'showtimes/%252e%252e%255cadmin',
      'showtimes/..%252f..%252fadmin',
      'showtimes/..%255csecret',
      '%252E%252E%252Fadmin',
      '%25252e%25252e%25252fadmin',
      '%2525252e%2525252e/admin',
      'foo%252f..%252fadmin',
      'foo%5cbar',
      'foo%255cbar',
      'foo%25255cbar',
      'foo%2fbar',
      'foo%252fbar',
      'showtimes/%252e%252e',
    ]) {
      assertThrowsCode(
        () => resolvePinnedPartnerUrl(BASE_URL, traversalPath),
        'PATH_TRAVERSAL_BLOCKED',
        `Nested traversal/separator blocked: ${traversalPath}`,
        errors
      );
    }
    // Malformed percent-encoding, overlong UTF-8, excessive nesting, and decoded control chars
    const tenFoldEncoded = '%25'.repeat(10) + '2e';
    for (const badPath of [
      'showtimes/%',
      'showtimes/%2',
      'showtimes/%ZZ',
      'showtimes/%E0%A4%A',
      'showtimes/%25ZZ',
      'showtimes/%252',
      'showtimes/%c0%af',
      'showtimes/%c1%9c',
      `showtimes/${tenFoldEncoded}`,
      'showtimes/a%00b',
      'showtimes/a%2500b',
      'showtimes/a%250d%250ab',
    ]) {
      assertThrowsCode(
        () => resolvePinnedPartnerUrl(BASE_URL, badPath),
        'INVALID_REQUEST_URL',
        `Malformed/dangerous encoding blocked: ${badPath}`,
        errors
      );
    }
    // Legitimate paths remain intact
    for (const [rel, expected] of [
      ['cinemas/pvr-ambience/showtimes?date=2026-12-31&lang=Hindi%203D', 'https://partner-api.example.com/v1/cinemas/pvr-ambience/showtimes?date=2026-12-31&lang=Hindi%203D'],
      ['/movies/kaveri-gold/details', 'https://partner-api.example.com/v1/movies/kaveri-gold/details'],
      ['cinemas/my..venue/showtimes', 'https://partner-api.example.com/v1/cinemas/my..venue/showtimes'],
      ['shows/2026-12-31?city=New%20Delhi', 'https://partner-api.example.com/v1/shows/2026-12-31?city=New%20Delhi'],
    ]) {
      const resolved = resolvePinnedPartnerUrl(BASE_URL, rel).toString();
      assert(resolved === expected, `Legitimate path broken: ${rel} -> ${resolved}`, errors);
    }
    // Ensure outbound client rejects double-encoded traversal BEFORE DNS or transport calls
    let preflightDnsCalled = false;
    let preflightTransportCalled = false;
    const preflightClient = createPartnerHttpClient({
      baseUrl: BASE_URL,
      dnsLookup: async () => {
        preflightDnsCalled = true;
        return [{ address: PUBLIC_IP_1, family: 4 }];
      },
      transportFn: async () => {
        preflightTransportCalled = true;
        return { statusCode: 200, headers: {}, body: Buffer.from('{}') };
      },
    });
    await assertRejectsCode(
      () => preflightClient.request({ path: 'showtimes/%252e%252e%252fadmin' }),
      'PATH_TRAVERSAL_BLOCKED',
      'Client rejects double-encoded traversal before outbound call',
      errors
    );
    assert(
      !preflightDnsCalled && !preflightTransportCalled,
      'DNS lookup and transport must NOT be called for traversal paths',
      errors
    );

    // Single, double, and repeatedly encoded traversal in baseUrl itself (with relativePath === '')
    for (const badBaseUrl of [
      'https://partner-api.example.com/v1/../admin',
      'https://partner-api.example.com/v1/%2e%2e/admin',
      'https://partner-api.example.com/v1/%252e%252e/admin',
      'https://partner-api.example.com/v1/%25252e%25252e%25252fadmin',
      'https://partner-api.example.com/v1/..%2fadmin',
      'https://partner-api.example.com/v1/..%255cadmin',
      'https://partner-api.example.com/v1/foo%2fbar',
      'https://partner-api.example.com/v1/foo%255cbar',
    ]) {
      assertThrowsCode(
        () => resolvePinnedPartnerUrl(badBaseUrl, ''),
        'PATH_TRAVERSAL_BLOCKED',
        `Traversal in baseUrl blocked (empty rel): ${badBaseUrl}`,
        errors
      );
      let baseDnsCalled = false;
      let baseTransportCalled = false;
      assertThrowsCode(
        () =>
          createPartnerHttpClient({
            baseUrl: badBaseUrl,
            dnsLookup: async () => {
              baseDnsCalled = true;
              return [{ address: PUBLIC_IP_1, family: 4 }];
            },
            transportFn: async () => {
              baseTransportCalled = true;
              return { statusCode: 200, headers: {}, body: Buffer.from('{}') };
            },
          }),
        'PATH_TRAVERSAL_BLOCKED',
        `Client rejects traversal baseUrl eagerly: ${badBaseUrl}`,
        errors
      );
      assert(
        !baseDnsCalled && !baseTransportCalled,
        `baseUrl ${badBaseUrl} must never trigger DNS or transport`,
        errors
      );
    }
    for (const malformedBaseUrl of [
      'https://partner-api.example.com/v1/%25ZZ',
      'https://partner-api.example.com/v1/%252',
      'https://partner-api.example.com/v1/%c0%af',
      'https://partner-api.example.com/v1/a%2500b',
      `https://partner-api.example.com/v1/${tenFoldEncoded}`,
    ]) {
      assertThrowsCode(
        () => resolvePinnedPartnerUrl(malformedBaseUrl, ''),
        'INVALID_REQUEST_URL',
        `Malformed encoding in baseUrl blocked: ${malformedBaseUrl}`,
        errors
      );
    }
    // Legitimate baseUrls with path prefixes remain intact
    assert(
      resolvePinnedPartnerUrl('https://partner-api.example.com/api/v2/cinemas', '').toString() ===
        'https://partner-api.example.com/api/v2/cinemas',
      'Legitimate baseUrl with path prefix must stay allowed',
      errors
    );
    assert(
      resolvePinnedPartnerUrl('https://partner-api.example.com', '').toString() ===
        'https://partner-api.example.com/',
      'Legitimate root baseUrl must stay allowed',
      errors
    );
    assertThrowsCode(
      () => resolvePinnedPartnerUrl('http://partner-api.example.com/v1', '/ping'),
      'INVALID_BASE_URL',
      'HTTP baseUrl blocked',
      errors
    );

    results.push('SSRF IPv4/IPv6 ranges, hostname guards & same-origin URL pinning');
  }

  // 2. DNS rebinding protection & pinned address handoff
  {
    const credHandle = resolvePartnerCredentialHandle(
      { authScheme: 'bearer_env', credentialEnvVar: TEST_ENV_VAR },
      { [TEST_ENV_VAR]: TEST_SECRET }
    );

    // Mixed answer containing 1 public + 1 private IP must be rejected completely
    const mixedClient = createPartnerHttpClient({
      baseUrl: BASE_URL,
      credentialHandle: credHandle,
      dnsLookup: async () => [
        { address: PUBLIC_IP_1, family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
      transportFn: async () => {
        throw new Error('Transport must NOT be called when any DNS record is private');
      },
    });
    await assertRejectsCode(
      () => mixedClient.request({ path: '/health' }),
      'SSRF_DNS_REBINDING_BLOCKED',
      'Mixed public/private DNS answer',
      errors
    );

    // Single lookup pinned into transport; even if DNS changes afterward, the client uses the pinned IP
    let dnsCalls = 0;
    let seenPinned = null;
    const pinnedClient = createPartnerHttpClient({
      baseUrl: BASE_URL,
      credentialHandle: credHandle,
      dnsLookup: async () => {
        dnsCalls += 1;
        if (dnsCalls === 1) return [{ address: PUBLIC_IP_1, family: 4 }];
        return [{ address: '169.254.169.254', family: 4 }]; // simulated DNS rebind on 2nd lookup
      },
      transportFn: async (opts) => {
        seenPinned = opts.pinnedAddress;
        assert(
          opts.headers.Authorization === `Bearer ${TEST_SECRET}`,
          'Server-side bearer header must be attached to transport',
          errors
        );
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ ok: true }), 'utf8'),
        };
      },
    });
    const firstRes = await pinnedClient.request({ path: '/health' });
    assert(
      firstRes.ok === true && firstRes.pinnedIp === PUBLIC_IP_1 && seenPinned?.address === PUBLIC_IP_1 && dnsCalls === 1,
      'First request must pin single DNS lookup result',
      errors
    );
    await assertRejectsCode(
      () => pinnedClient.request({ path: '/health' }),
      'SSRF_DNS_REBINDING_BLOCKED',
      'Rebound metadata IP on subsequent request',
      errors
    );

    results.push('DNS rebinding protection (mixed record block, single-shot IP pinning)');
  }

  // 3. Method/header/redirect/body/response-size/content-type/timeout/AbortSignal/redaction
  {
    const credHandle = resolvePartnerCredentialHandle(
      { authScheme: 'bearer_env', credentialEnvVar: TEST_ENV_VAR },
      { [TEST_ENV_VAR]: TEST_SECRET }
    );
    const makeClient = (transportFn, overrides = {}) =>
      createPartnerHttpClient({
        baseUrl: BASE_URL,
        credentialHandle: credHandle,
        dnsLookup: async () => [{ address: PUBLIC_IP_2, family: 4 }],
        transportFn,
        maxResponseBytes: 1024,
        maxRequestBytes: 1024,
        ...overrides,
      });

    // Disallowed method
    await assertRejectsCode(
      () => makeClient(async () => ({})).request({ method: 'DELETE', path: '/items/1' }),
      'INVALID_REQUEST_METHOD',
      'DELETE disallowed',
      errors
    );

    // Header injection / reserved headers & auth header override blocked
    await assertRejectsCode(
      () =>
        makeClient(async () => ({})).request({
          path: '/health',
          headers: { Authorization: 'Bearer SPOOFED' },
        }),
      'FORBIDDEN_REQUEST_HEADER',
      'Caller Authorization override blocked',
      errors
    );
    await assertRejectsCode(
      () =>
        makeClient(async () => ({})).request({
          path: '/health',
          headers: { Host: 'evil.example.com' },
        }),
      'FORBIDDEN_REQUEST_HEADER',
      'Host override blocked',
      errors
    );
    await assertRejectsCode(
      () =>
        makeClient(async () => ({})).request({
          path: '/health',
          headers: { 'X-Custom': 'ok\r\nX-Injected: evil' },
        }),
      'INVALID_REQUEST_HEADER',
      'CRLF injection blocked',
      errors
    );

    // Body on GET disallowed; oversized POST body blocked
    await assertRejectsCode(
      () => makeClient(async () => ({})).request({ method: 'GET', path: '/health', body: { a: 1 } }),
      'INVALID_REQUEST_BODY',
      'GET body disallowed',
      errors
    );
    await assertRejectsCode(
      () =>
        makeClient(async () => ({})).request({
          method: 'POST',
          path: '/query',
          body: { pad: 'x'.repeat(2048) },
        }),
      'REQUEST_TOO_LARGE',
      'Oversized POST body',
      errors
    );

    // 3xx redirects blocked
    for (const status of [301, 302, 307, 308]) {
      await assertRejectsCode(
        () =>
          makeClient(async () => ({
            statusCode: status,
            headers: { location: 'https://169.254.169.254/latest/meta-data' },
            body: Buffer.alloc(0),
          })).request({ path: '/health' }),
        'REDIRECT_BLOCKED',
        `Redirect ${status} blocked`,
        errors
      );
    }

    // Response size cap
    await assertRejectsCode(
      () =>
        makeClient(async () => ({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.alloc(2048, 0x61),
        })).request({ path: '/big' }),
      'RESPONSE_TOO_LARGE',
      'Oversized response rejected',
      errors
    );

    // Non-JSON content-type & malformed JSON
    await assertRejectsCode(
      () =>
        makeClient(async () => ({
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('<html>oops</html>', 'utf8'),
        })).request({ path: '/html' }),
      'INVALID_CONTENT_TYPE',
      'HTML response rejected',
      errors
    );
    await assertRejectsCode(
      () =>
        makeClient(async () => ({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('{bad', 'utf8'),
        })).request({ path: '/bad-json' }),
      'INVALID_JSON_RESPONSE',
      'Malformed JSON rejected',
      errors
    );

    // HTTP status classification + secret redaction
    try {
      await makeClient(async () => ({
        statusCode: 401,
        headers: {},
        body: Buffer.from(`Unauthorized token ${TEST_SECRET}`, 'utf8'),
      })).request({ path: '/health' });
      errors.push('401 should have thrown');
    } catch (err) {
      assert(err.code === 'PARTNER_AUTH_FAILED' && err.retryable === false, '401 must be non-retryable PARTNER_AUTH_FAILED', errors);
      assert(!err.message.includes(TEST_SECRET), '401 error must redact secret', errors);
    }
    try {
      await makeClient(async () => ({
        statusCode: 503,
        headers: {},
        body: Buffer.from(`Unavailable ${TEST_SECRET}`, 'utf8'),
      })).request({ path: '/health' });
      errors.push('503 should have thrown');
    } catch (err) {
      assert(err.code === 'PARTNER_UPSTREAM_ERROR' && err.retryable === true, '503 must be retryable PARTNER_UPSTREAM_ERROR', errors);
      assert(!err.message.includes(TEST_SECRET), '503 error must redact secret', errors);
    }

    // Timeout & AbortSignal
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    let abortedCorrectly = false;
    try {
      await makeClient(async () => ({})).request({ path: '/health', signal: abortCtrl.signal });
    } catch (err) {
      abortedCorrectly = err?.name === 'AbortError';
    }
    assert(abortedCorrectly, 'Pre-aborted AbortSignal must throw AbortError', errors);

    await assertRejectsCode(
      () =>
        makeClient(async () => {
          throw new PartnerHttpError('PARTNER_TIMEOUT', 'Partner request timed out after 1000ms.', {
            retryable: true,
          });
        }).request({ path: '/slow' }),
      'PARTNER_TIMEOUT',
      'Timeout error propagated',
      errors
    );

    results.push('HTTP method/header/redirect/size/JSON/status/timeout/abort/redaction guards');
  }

  // 4. Reusable connector interface, empty default registry, integration service probe & runProviderSync
  {
    const emptyRegistry = createPartnerConnectorRegistry();
    assert(emptyRegistry.list().length === 0, 'Default connector registry must ship empty', errors);

    // Reject reserved names, demo source, manual-review bypass, missing probe
    assertThrowsCode(
      () =>
        validatePartnerConnectorDefinition({
          providerName: 'demo',
          displayName: 'Demo',
          dataSource: 'provider',
          integrationMode: 'pull_api',
          requiresManualReview: true,
          capabilities: {},
          probe: async () => ({ ok: true }),
        }),
      'RESERVED_PROVIDER_NAME',
      'Reserved demo connector name',
      errors
    );
    assertThrowsCode(
      () =>
        validatePartnerConnectorDefinition({
          providerName: 'synthetic-partner',
          displayName: 'Synthetic',
          dataSource: 'provider',
          integrationMode: 'pull_api',
          requiresManualReview: false,
          capabilities: {},
          probe: async () => ({ ok: true }),
        }),
      'MANUAL_REVIEW_REQUIRED',
      'Cannot bypass manual review in connector',
      errors
    );
    assertThrowsCode(
      () =>
        validatePartnerConnectorDefinition({
          providerName: 'synthetic-partner',
          displayName: 'Synthetic',
          dataSource: 'demo',
          integrationMode: 'pull_api',
          requiresManualReview: true,
          capabilities: {},
          probe: async () => ({ ok: true }),
        }),
      'INVALID_DATA_SOURCE',
      'Connector cannot target demo dataSource',
      errors
    );

    // Register a SYNTHETIC test-only connector (never registered in production code)
    let probeCalls = 0;
    let snapshotAttempts = 0;
    let failSnapshotMode = 'retry_once';
    const syntheticDef = {
      providerName: 'synthetic-test-partner',
      displayName: 'Synthetic Test Partner',
      dataSource: 'provider',
      integrationMode: 'pull_api',
      requiresManualReview: true,
      capabilities: {
        hasMetadata: false,
        hasShowtimes: true,
        hasBasePrice: true,
        hasConvenienceFee: false,
        hasTaxes: false,
        hasDeepLink: false,
      },
      async probe({ httpClient }) {
        probeCalls += 1;
        const r = await httpClient.request({ method: 'GET', path: '/health' });
        return { ok: r.ok, code: 'PING_OK', message: 'Synthetic probe OK' };
      },
      async fetchSnapshot({ httpClient }) {
        snapshotAttempts += 1;
        if (failSnapshotMode === 'retry_once' && snapshotAttempts === 1) {
          throw new PartnerHttpError('PARTNER_UPSTREAM_ERROR', `503 error ${TEST_SECRET}`, {
            status: 503,
            retryable: true,
          });
        }
        if (failSnapshotMode === 'auth_401') {
          throw new PartnerHttpError('PARTNER_AUTH_FAILED', `401 error ${TEST_SECRET}`, {
            status: 401,
            retryable: false,
          });
        }
        const r = await httpClient.request({ method: 'GET', path: '/showtimes' });
        return {
          isFullSnapshot: false,
          showtimes: r.json.showtimes,
        };
      },
    };
    const registry = createPartnerConnectorRegistry();
    registry.register(syntheticDef);
    assertThrowsCode(
      () => registry.register(syntheticDef),
      'CONNECTOR_ALREADY_REGISTERED',
      'Duplicate connector registration blocked',
      errors
    );

    // Unregistered provider returns honest NO_LIVE_CONNECTOR_REGISTERED
    const unregRes = await executePartnerConnectorProbe({
      registry,
      integration: { providerName: 'unknown-partner', integrationMode: 'pull_api' },
      credentialHandle: resolvePartnerCredentialHandle({ authScheme: 'none' }, {}),
    });
    assert(
      unregRes.ok === false && unregRes.code === 'NO_LIVE_CONNECTOR_REGISTERED',
      'Unregistered connector must return honest NO_LIVE_CONNECTOR_REGISTERED',
      errors
    );

    // Invalid baseUrl inside executePartnerConnectorProbe returns structured failure (never throws uncaught)
    const badUrlProbe = await executePartnerConnectorProbe({
      registry,
      integration: {
        providerName: 'synthetic-test-partner',
        integrationMode: 'pull_api',
        baseUrl: 'http://127.0.0.1:8080/api',
      },
      credentialHandle: resolvePartnerCredentialHandle({ authScheme: 'none' }, {}),
    });
    assert(
      badUrlProbe.ok === false && badUrlProbe.code === 'INVALID_BASE_URL',
      `Invalid baseUrl probe must return INVALID_BASE_URL cleanly, got ${JSON.stringify(badUrlProbe)}`,
      errors
    );

    // Connector snapshot attempting to spoof demo dataSource / isDemo=true is rejected
    const spoofAdapter = createPartnerSyncAdapter({
      definition: {
        providerName: 'spoof-test-partner',
        displayName: 'Spoof Partner',
        dataSource: 'provider',
        integrationMode: 'manual_portal',
        requiresManualReview: true,
        capabilities: { hasShowtimes: true },
        probe: async () => ({ ok: true }),
        fetchSnapshot: async () => ({
          dataSource: 'demo',
          isDemo: true,
          showtimes: [],
        }),
      },
      integration: {
        providerName: 'spoof-test-partner',
        displayName: 'Spoof Partner',
        dataSource: 'provider',
        integrationMode: 'manual_portal',
        authScheme: 'none',
        requiresManualReview: true,
        commercialAgreementVerified: true,
        isEnabled: true,
        maxRequestsPerMinute: 60,
      },
    });
    await assertRejectsCode(
      () => spoofAdapter.fetchSnapshot(),
      'INVALID_DATA_SOURCE',
      'Connector snapshot spoofing demo dataSource blocked',
      errors
    );

    // Integration service invokes registered connector probe via hardened HTTP client
    const db = createInMemoryIntegrationDb();
    const auditLog = createAuditLogService({ pool: db.pool });
    const httpClientOptions = {
      dnsLookup: async () => [{ address: PUBLIC_IP_1, family: 4 }],
      transportFn: async ({ url }) => {
        if (url.pathname.endsWith('/health')) {
          return {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify({ status: 'ok' }), 'utf8'),
          };
        }
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({
              showtimes: [
                {
                  externalId: 'syn-st-1',
                  cityKey: 'gurugram',
                  movieKey: 'prov-movie-1',
                  cinemaKey: 'prov-cin-1',
                  showDate: '2026-12-31',
                  startsAt: '2026-12-31T14:00:00Z',
                  language: 'Hindi',
                  format: '3D',
                  availability: 'unknown',
                  pricing: { basePricePaise: 32000 },
                },
              ],
            }),
            'utf8'
          ),
        };
      },
    };

    const intService = createPartnerIntegrationService({
      pool: db.pool,
      auditLog,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      connectorRegistry: registry,
      httpClientOptions,
    });
    const actor = { id: crypto.randomUUID(), email: 'admin@cinecompare.test', role: 'admin' };
    const integration = await intService.createIntegration({
      payload: {
        providerName: 'synthetic-test-partner',
        displayName: 'Synthetic Test Partner',
        integrationMode: 'pull_api',
        baseUrl: BASE_URL,
        authScheme: 'bearer_env',
        credentialEnvVar: TEST_ENV_VAR,
        commercialAgreementVerified: true,
        isEnabled: true,
      },
      actor,
    });
    const probeOutcome = await intService.validateIntegrationConnection({
      integrationId: integration.id,
      actor,
    });
    assert(
      probeOutcome.ok === true && probeOutcome.integration.status === 'verified' && probeCalls === 1,
      'Registered connector probe should verify integration via hardened HTTP client',
      errors
    );

    // Sync adapter works with runProviderSync(): retry recovery on 503 + preserves base_only & 3D
    const adapter = createPartnerSyncAdapter({
      definition: syntheticDef,
      integration,
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      httpClientOptions,
    });
    assert(validateConnector(adapter) === true, 'Adapter must satisfy sync/contracts.mjs', errors);

    const store = createFakeSyncStore();
    const syncOk = await runProviderSync({
      connector: adapter,
      store,
      options: { maxRetries: 2, retryBackoffBaseMs: 1, minIntervalMs: 0, todayIst: '2026-12-30' },
    });
    assert(
      syncOk.status === 'succeeded' &&
        syncOk.attempts === 2 &&
        store.showtimes.length === 1 &&
        store.showtimes[0].format === '3D' &&
        store.showtimes[0].pricingCompleteness === 'base_only' &&
        store.showtimes[0].convenienceFeePaise === null &&
        store.showtimes[0].taxPaise === null,
      `Expected retry recovery + honest base_only/3D record, got ${JSON.stringify(syncOk)}`,
      errors
    );

    // 401 fails fast without retrying and redacts secret in sync_runs
    failSnapshotMode = 'auth_401';
    snapshotAttempts = 0;
    const syncFail = await runProviderSync({
      connector: adapter,
      store,
      options: { maxRetries: 3, retryBackoffBaseMs: 1, minIntervalMs: 0, todayIst: '2026-12-30' },
    });
    assert(
      syncFail.status === 'failed' &&
        syncFail.attempts === 1 &&
        !String(syncFail.error).includes(TEST_SECRET) &&
        !JSON.stringify(store.runs).includes(TEST_SECRET),
      `401 must fail fast with redacted error, got ${JSON.stringify(syncFail)}`,
      errors
    );

    // Zero fake live partner connectors or secret imports in src/
    const connectorSrc = fs.readFileSync(
      path.join(projectRoot, 'server/partners/connectorBase.mjs'),
      'utf8'
    );
    assert(
      !connectorSrc.includes('bookmyshow') && !connectorSrc.includes('district.in'),
      'connectorBase.mjs must not reference unauthorized platforms',
      errors
    );

    results.push('Connector contract, empty registry, probe wiring & runProviderSync() retry/redaction');
  }

  console.log('--- CINECOMPARE PHASE 8B.1 PARTNER CONNECTOR CHECK REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error('FAIL  partner-connector-check:', err);
  process.exit(1);
});
