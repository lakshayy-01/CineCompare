/**
 * Provider-neutral Connector Conformance Harness (Phase 8B.3).
 *
 * Verifies that any future authorized cinema partner connector satisfies
 * CineCompare's contract, SSRF/HTTPS/redirect safety, credential redaction,
 * demo/provider isolation, pricing/availability honesty, and staging-only
 * boundaries before it is registered in production.
 *
 * Intentionally ships with zero bundled fake live partner data and zero
 * references to unauthorized third-party platforms.
 */
import crypto from 'node:crypto';
import {
  createPartnerConnectorRegistry,
  createPartnerSyncAdapter,
  executePartnerConnectorProbe,
  validatePartnerConnectorDefinition,
} from './connectorBase.mjs';
import { resolvePartnerCredentialHandle } from './credentials.mjs';
import { createPartnerHttpClient } from './outboundHttp.mjs';
import {
  DRY_RUN_BANNER,
  normalizeStagedShowtimeRecord,
  stagePartnerSync,
} from './stagingSync.mjs';

const SYNTHETIC_PUBLIC_IP = '93.184.216.34';
const SYNTHETIC_CONFORMANCE_SECRET = 'CONFORMANCE_SYNTHETIC_SECRET_DO_NOT_LEAK';

function defaultSyntheticCinema() {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    city_id: '00000000-0000-4000-8000-000000000002',
    cinema_key: 'conformance-cinema',
  };
}

function defaultSyntheticMovie() {
  return {
    id: '00000000-0000-4000-8000-000000000003',
    title: 'Conformance Fixture Film',
  };
}

function recordResult(checks, name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '') });
}

function buildEffectiveEnv(integration, env) {
  const effective = { ...env };
  const envVar = integration?.credentialEnvVar;
  if (typeof envVar === 'string' && envVar.trim() && !effective[envVar]) {
    effective[envVar] = SYNTHETIC_CONFORMANCE_SECRET;
  }
  return effective;
}

/**
 * Runs the provider-neutral conformance suite against a partner connector
 * definition and integration config using mocked HTTP transport (no network).
 */
export async function runPartnerConnectorConformanceSuite({
  definition,
  integration,
  env = process.env,
  validFixture = null,
  invalidShowtimeFixtures = null,
  httpClientOptions = {},
} = {}) {
  const checks = [];
  const effectiveEnv = buildEffectiveEnv(integration, env);
  const envSecret =
    integration?.credentialEnvVar && effectiveEnv[integration.credentialEnvVar]
      ? String(effectiveEnv[integration.credentialEnvVar])
      : SYNTHETIC_CONFORMANCE_SECRET;

  const baseHttpOpts = {
    dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
    transportFn: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(validFixture ?? { showtimes: [] }), 'utf8'),
    }),
    ...httpClientOptions,
  };

  // 1. Contract validation & registry guardrails
  try {
    validatePartnerConnectorDefinition(definition);
    const registry = createPartnerConnectorRegistry();
    registry.register(definition);

    let rejectedDemo = false;
    try {
      registry.register({ ...definition, providerName: 'conformance-demo-chk', dataSource: 'demo' });
    } catch (err) {
      rejectedDemo = err?.code === 'INVALID_DATA_SOURCE';
    }

    let rejectedNoReview = false;
    try {
      registry.register({
        ...definition,
        providerName: 'conformance-norev-chk',
        requiresManualReview: false,
      });
    } catch (err) {
      rejectedNoReview = err?.code === 'MANUAL_REVIEW_REQUIRED';
    }

    if (rejectedDemo && rejectedNoReview) {
      recordResult(checks, 'contract_validation', true, 'Definition valid; registry rejects demo and manual-review bypass.');
    } else {
      recordResult(checks, 'contract_validation', false, `Registry guardrail failed (demo=${rejectedDemo}, noReview=${rejectedNoReview}).`);
    }
  } catch (err) {
    recordResult(checks, 'contract_validation', false, err?.message ?? 'Contract validation failed.');
  }

  // 2. Provider isolation on integration config
  {
    const ok =
      Boolean(integration) &&
      integration.dataSource === 'provider' &&
      integration.isDemo !== true &&
      integration.requiresManualReview === true &&
      integration.providerName === definition?.providerName;
    recordResult(
      checks,
      'provider_isolation',
      ok,
      ok
        ? 'Integration enforces dataSource="provider", isDemo=false, requiresManualReview=true.'
        : 'Integration violates provider isolation or manual-review contract.'
    );
  }

  // 3. HTTPS, SSRF (loopback + metadata IP), and double-encoded path traversal guards
  try {
    let transportCalls = 0;
    const countingTransport = async () => {
      transportCalls += 1;
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') };
    };
    const credHandle = resolvePartnerCredentialHandle(integration, effectiveEnv);
    const guardIssues = [];

    // 3a. http:// baseUrl
    try {
      createPartnerHttpClient({
        baseUrl: 'http://partner-conformance.example.com/v1',
        credentialHandle: credHandle,
        transportFn: countingTransport,
        dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
      });
      guardIssues.push('http:// baseUrl was allowed');
    } catch (err) {
      if (err?.code !== 'INVALID_BASE_URL') guardIssues.push(`http:// returned unexpected code ${err?.code}`);
    }

    // 3b. Loopback 127.0.0.1
    try {
      const loopbackClient = createPartnerHttpClient({
        baseUrl: integration.baseUrl,
        credentialHandle: credHandle,
        transportFn: countingTransport,
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      });
      await loopbackClient.request({ method: 'GET', path: '/showtimes' });
      guardIssues.push('127.0.0.1 loopback was allowed');
    } catch (err) {
      if (err?.code !== 'SSRF_DNS_REBINDING_BLOCKED' && err?.code !== 'SSRF_BLOCKED_IP') {
        guardIssues.push(`127.0.0.1 returned unexpected code ${err?.code}`);
      }
    }

    // 3c. Cloud metadata 169.254.169.254
    try {
      const metaClient = createPartnerHttpClient({
        baseUrl: integration.baseUrl,
        credentialHandle: credHandle,
        transportFn: countingTransport,
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      });
      await metaClient.request({ method: 'GET', path: '/showtimes' });
      guardIssues.push('169.254.169.254 metadata IP was allowed');
    } catch (err) {
      if (err?.code !== 'SSRF_DNS_REBINDING_BLOCKED' && err?.code !== 'SSRF_BLOCKED_IP') {
        guardIssues.push(`169.254.169.254 returned unexpected code ${err?.code}`);
      }
    }

    // 3d. Double-encoded path traversal %252e%252e
    try {
      const travClient = createPartnerHttpClient({
        baseUrl: integration.baseUrl,
        credentialHandle: credHandle,
        transportFn: countingTransport,
        dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
      });
      await travClient.request({ method: 'GET', path: '/%252e%252e/secret' });
      guardIssues.push('double-encoded path traversal was allowed');
    } catch (err) {
      if (err?.code !== 'PATH_TRAVERSAL_BLOCKED') {
        guardIssues.push(`traversal returned unexpected code ${err?.code}`);
      }
    }

    if (transportCalls !== 0) {
      guardIssues.push(`blocked requests triggered ${transportCalls} outbound transport call(s)`);
    }

    recordResult(
      checks,
      'https_and_ssrf_guard',
      guardIssues.length === 0,
      guardIssues.length === 0
        ? 'http://, 127.0.0.1, 169.254.169.254, and %252e%252e blocked with zero transport calls.'
        : guardIssues.join('; ')
    );
  } catch (err) {
    recordResult(checks, 'https_and_ssrf_guard', false, err?.message ?? 'SSRF/HTTPS guard check errored.');
  }

  // 4. Redirect blocking (302 -> REDIRECT_BLOCKED)
  try {
    const credHandle = resolvePartnerCredentialHandle(integration, effectiveEnv);
    const redirClient = createPartnerHttpClient({
      baseUrl: integration.baseUrl,
      credentialHandle: credHandle,
      dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
      transportFn: async () => ({
        statusCode: 302,
        headers: { location: 'https://other-origin.example.com/steal' },
        body: Buffer.from(''),
      }),
    });
    let code = null;
    try {
      await redirClient.request({ method: 'GET', path: '/showtimes' });
    } catch (err) {
      code = err?.code ?? null;
    }
    recordResult(
      checks,
      'redirect_blocking',
      code === 'REDIRECT_BLOCKED',
      code === 'REDIRECT_BLOCKED'
        ? 'HTTP 302 blocked with REDIRECT_BLOCKED.'
        : `Expected REDIRECT_BLOCKED, got ${code ?? 'resolved response'}.`
    );
  } catch (err) {
    recordResult(checks, 'redirect_blocking', false, err?.message ?? 'Redirect check errored.');
  }

  // 5. Credential redaction across handle serialization, probe errors, and snapshot errors
  try {
    const credHandle = resolvePartnerCredentialHandle(integration, effectiveEnv);
    const issues = [];
    if (!credHandle.ok) {
      issues.push(`credentialHandle failed to resolve (${credHandle.status?.code})`);
    } else {
      if (JSON.stringify(credHandle).includes(envSecret)) {
        issues.push('secret exposed in serialized credentialHandle');
      }

      const registry = createPartnerConnectorRegistry();
      registry.register({
        ...definition,
        probe: async () => {
          throw new Error(`upstream probe error leaking ${envSecret}`);
        },
        fetchSnapshot: async () => {
          throw new Error(`upstream fetch error leaking ${envSecret}`);
        },
      });
      const probeRes = await executePartnerConnectorProbe({
        registry,
        integration,
        credentialHandle: credHandle,
        httpClientOptions: baseHttpOpts,
      });
      if (JSON.stringify(probeRes).includes(envSecret)) {
        issues.push('secret leaked in executePartnerConnectorProbe error');
      }

      // Also probe the real definition against a 401 body echoing the secret
      const realReg = createPartnerConnectorRegistry();
      realReg.register(definition);
      const realProbeRes = await executePartnerConnectorProbe({
        registry: realReg,
        integration,
        credentialHandle: credHandle,
        httpClientOptions: {
          dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
          transportFn: async () => ({
            statusCode: 401,
            headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify({ error: `invalid token ${envSecret}` }), 'utf8'),
          }),
        },
      });
      if (JSON.stringify(realProbeRes).includes(envSecret)) {
        issues.push('secret leaked in connector probe 401 error path');
      }

      const adapter = createPartnerSyncAdapter({
        definition,
        integration,
        env: effectiveEnv,
        httpClientOptions: {
          dnsLookup: async () => [{ address: SYNTHETIC_PUBLIC_IP, family: 4 }],
          transportFn: async () => ({
            statusCode: 401,
            headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify({ error: `unauthorized ${envSecret}` }), 'utf8'),
          }),
        },
      });
      let fetchRejectedOn401 = false;
      try {
        await adapter.fetchSnapshot();
      } catch (err) {
        fetchRejectedOn401 = true;
        if (String(err?.message ?? '').includes(envSecret)) {
          issues.push('secret leaked in connector fetchSnapshot 401 error path');
        }
      }
      if (!fetchRejectedOn401) {
        issues.push('connector fetchSnapshot silently swallowed HTTP 401 instead of rejecting');
      }
    }

    recordResult(
      checks,
      'credential_redaction',
      issues.length === 0,
      issues.length === 0
        ? 'Synthetic secret redacted from handle, probe errors, and snapshot errors.'
        : issues.join('; ')
    );
  } catch (err) {
    recordResult(checks, 'credential_redaction', false, err?.message ?? 'Credential redaction check errored.');
  }

  // 6. Snapshot isolation & mandatory manual review (including demo spoof rejection)
  try {
    const issues = [];
    const adapter = createPartnerSyncAdapter({
      definition,
      integration,
      env: effectiveEnv,
      httpClientOptions: baseHttpOpts,
    });
    const snap = await adapter.fetchSnapshot();
    if (snap.dataSource !== 'provider' || snap.isDemo !== false || snap.requiresManualReview !== true) {
      issues.push('adapter snapshot did not stamp dataSource="provider", isDemo=false, requiresManualReview=true');
    }

    // Verify adapter rejects spoofed demo snapshots from a misbehaving connector
    const spoofAdapter = createPartnerSyncAdapter({
      definition: {
        ...definition,
        fetchSnapshot: async () => ({ dataSource: 'demo', isDemo: true, showtimes: [] }),
      },
      integration,
      env: effectiveEnv,
      httpClientOptions: baseHttpOpts,
    });
    let spoofBlocked = false;
    try {
      await spoofAdapter.fetchSnapshot();
    } catch (err) {
      spoofBlocked = err?.code === 'INVALID_DATA_SOURCE';
    }
    if (!spoofBlocked) {
      issues.push('adapter failed to block spoofed demo snapshot');
    }

    recordResult(
      checks,
      'snapshot_isolation_and_manual_review',
      issues.length === 0,
      issues.length === 0
        ? 'Snapshot stamped provider/non-demo/manual-review; demo spoof blocked.'
        : issues.join('; ')
    );
  } catch (err) {
    recordResult(checks, 'snapshot_isolation_and_manual_review', false, err?.message ?? 'Snapshot isolation check errored.');
  }

  // 7. Pricing, availability, format & HTTPS booking URL honesty
  try {
    const issues = [];
    const cinemaRow = defaultSyntheticCinema();
    const movieRow = defaultSyntheticMovie();
    const providerName = definition.providerName;

    // 7a. Probe standard honesty invariants against staging normalization
    const baseOnly = normalizeStagedShowtimeRecord(
      {
        cinemaKey: cinemaRow.cinema_key,
        movieKey: 'conformance-movie',
        showDate: '2026-12-31',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '3D',
        seatTier: 'Prime',
        pricing: { basePricePaise: 30000 },
      },
      { cinemaRow, movieRow, providerName }
    );
    if (
      baseOnly.proposedPayload.pricing.convenienceFeePaise !== null ||
      baseOnly.proposedPayload.pricing.taxPaise !== null ||
      baseOnly.proposedPayload.pricing.finalPayablePaise !== null
    ) {
      issues.push('missing fees/tax were fabricated instead of remaining null');
    }
    if (baseOnly.proposedPayload.availability !== 'unknown') {
      issues.push(`missing availability became "${baseOnly.proposedPayload.availability}" instead of "unknown"`);
    }
    if (baseOnly.proposedPayload.format !== '3D') {
      issues.push(`format "3D" was altered to "${baseOnly.proposedPayload.format}"`);
    }

    const imax3d = normalizeStagedShowtimeRecord(
      {
        cinemaKey: cinemaRow.cinema_key,
        movieKey: 'conformance-movie',
        showDate: '2026-12-31',
        displayTime: '09:30 PM',
        language: 'English',
        format: 'IMAX 3D',
        seatTier: 'Prime',
        availability: 'sold_out',
        pricing: null,
      },
      { cinemaRow, movieRow, providerName }
    );
    if (imax3d.proposedPayload.format !== '3D IMAX' || imax3d.proposedPayload.pricing.pricingCompleteness !== 'none') {
      issues.push('IMAX 3D format or null pricing completeness was not preserved');
    }

    // 7b. Reject non-HTTPS bookingUrl
    let badUrlRejected = false;
    try {
      normalizeStagedShowtimeRecord(
        {
          cinemaKey: cinemaRow.cinema_key,
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '07:30 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
          bookingUrl: 'http://insecure.example.com/book',
          pricing: { basePricePaise: 20000 },
        },
        { cinemaRow, movieRow, providerName }
      );
    } catch {
      badUrlRejected = true;
    }
    if (!badUrlRejected) issues.push('non-HTTPS bookingUrl was not rejected');

    // 7c. Reject demo record
    let demoRejected = false;
    try {
      normalizeStagedShowtimeRecord(
        {
          dataSource: 'demo',
          cinemaKey: cinemaRow.cinema_key,
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '07:30 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
        },
        { cinemaRow, movieRow, providerName }
      );
    } catch (err) {
      demoRejected = err?.code === 'DEMO_DATA_REJECTED';
    }
    if (!demoRejected) issues.push('demo record was not rejected');

    // 7d. Require a validFixture with at least one showtime so the connector itself is exercised
    if (!validFixture || !Array.isArray(validFixture.showtimes) || validFixture.showtimes.length === 0) {
      issues.push('validFixture with non-empty showtimes[] is required to verify connector honesty');
    } else {
      const adapter = createPartnerSyncAdapter({
        definition,
        integration,
        env: effectiveEnv,
        httpClientOptions: baseHttpOpts,
      });
      const snap = await adapter.fetchSnapshot();
      const showtimes = Array.isArray(snap.showtimes) ? snap.showtimes : [];
      if (showtimes.length === 0) {
        issues.push('connector fetchSnapshot returned zero showtimes for non-empty validFixture');
      }
      for (let i = 0; i < showtimes.length; i += 1) {
        const rec = showtimes[i];
        try {
          normalizeStagedShowtimeRecord(rec, { cinemaRow, movieRow, providerName });
        } catch (err) {
          issues.push(`validFixture.showtimes[${i}] rejected: ${err?.code ?? err?.message}`);
        }
      }
    }

    // 7e. Confirm invalidShowtimeFixtures are all rejected
    if (Array.isArray(invalidShowtimeFixtures)) {
      for (let i = 0; i < invalidShowtimeFixtures.length; i += 1) {
        try {
          normalizeStagedShowtimeRecord(invalidShowtimeFixtures[i], {
            cinemaRow,
            movieRow,
            providerName,
          });
          issues.push(`invalidShowtimeFixtures[${i}] was unexpectedly accepted`);
        } catch {
          // expected rejection
        }
      }
    }

    recordResult(
      checks,
      'pricing_and_availability_honesty',
      issues.length === 0,
      issues.length === 0
        ? 'NULL fees preserved (zero demo GST), unknown default, 3D/3D IMAX preserved, HTTPS/demo guards enforced.'
        : issues.join('; ')
    );
  } catch (err) {
    recordResult(checks, 'pricing_and_availability_honesty', false, err?.message ?? 'Honesty check errored.');
  }

  // 8. Staging-only — zero direct canonical writes
  try {
    const registry = createPartnerConnectorRegistry();
    registry.register(definition);
    const forbiddenHooks = ['publishShowtimes', 'writeCanonical', 'upsertShowtimes', 'approveSubmission'].filter(
      (k) => typeof definition?.[k] === 'function'
    );
    const fakeIntegrationService = {
      async getIntegrationById() {
        return {
          ...integration,
          id: integration.id ?? crypto.randomUUID(),
          dataSource: 'provider',
          isDemo: false,
          requiresManualReview: true,
        };
      },
    };
    const drySummary = await stagePartnerSync({
      integrationId: integration.id ?? crypto.randomUUID(),
      integrationService: fakeIntegrationService,
      connectorRegistry: registry,
      pool: null,
      auditLog: null,
      env: effectiveEnv,
      httpClientOptions: baseHttpOpts,
      options: { dryRun: true },
    });

    const ok =
      forbiddenHooks.length === 0 &&
      drySummary.banner === DRY_RUN_BANNER &&
      drySummary.publishedCount === 0 &&
      drySummary.recordsStaged === 0 &&
      drySummary.requiresManualReview === true;

    recordResult(
      checks,
      'staging_only_no_direct_writes',
      ok,
      ok
        ? 'No canonical write hooks exposed; dry-run staging produced zero writes and publishedCount=0.'
        : `Staging boundary violation (hooks=${forbiddenHooks.join(',')}, status=${drySummary.status}, published=${drySummary.publishedCount}).`
    );
  } catch (err) {
    recordResult(checks, 'staging_only_no_direct_writes', false, err?.message ?? 'Staging-only check errored.');
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0,
    passed,
    failed,
    checks,
  };
}
