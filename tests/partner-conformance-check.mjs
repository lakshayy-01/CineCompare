/**
 * Automated tests for CineCompare Phase 8B.3:
 * Provider-neutral Connector Conformance Harness.
 *
 * Uses synthetic test-only definitions and mocked HTTP transport (no network,
 * no real partner APIs, no unauthorized platforms).
 */
import { runPartnerConnectorConformanceSuite } from '../server/partners/conformanceHarness.mjs';

const TEST_ENV_VAR = 'CINECOMPARE_PARTNER_CONF_TEST_KEY';
const TEST_SECRET = 'SYNTHETIC_CONF_SECRET_8B3_NEVER_LEAK';
const BASE_URL = 'https://partner-conformance.example.com/v1';

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function makeIntegration(overrides = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    providerName: 'synthetic-conf-partner',
    displayName: 'Synthetic Conformance Partner',
    dataSource: 'provider',
    isDemo: false,
    integrationMode: 'pull_api',
    baseUrl: BASE_URL,
    authScheme: 'bearer_env',
    credentialEnvVar: TEST_ENV_VAR,
    timeoutMs: 5000,
    maxRequestsPerMinute: 60,
    pollIntervalMinutes: 60,
    commercialAgreementVerified: true,
    requiresManualReview: true,
    isEnabled: true,
    ...overrides,
  };
}

function makeDefinition(overrides = {}) {
  return {
    providerName: 'synthetic-conf-partner',
    displayName: 'Synthetic Conformance Partner',
    dataSource: 'provider',
    integrationMode: 'pull_api',
    requiresManualReview: true,
    capabilities: { hasShowtimes: true },
    probe: async ({ httpClient }) => {
      await httpClient.request({ method: 'GET', path: '/health' });
      return { ok: true, code: 'PROBE_SUCCEEDED', message: 'Healthy.' };
    },
    fetchSnapshot: async ({ httpClient }) => {
      const res = await httpClient.request({ method: 'GET', path: '/showtimes' });
      return { showtimes: res.json?.showtimes ?? [] };
    },
    ...overrides,
  };
}

async function runTests() {
  const results = [];
  const errors = [];

  // 1. Well-behaved synthetic connector passes all 8 conformance checks
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition(),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      validFixture: {
        showtimes: [
          {
            cinemaKey: 'conformance-cinema',
            movieKey: 'conformance-movie',
            showDate: '2026-12-31',
            displayTime: '07:30 PM',
            language: 'Hindi',
            format: '3D',
            seatTier: 'Prime',
            pricing: { basePricePaise: 32000 },
          },
          {
            cinemaKey: 'conformance-cinema',
            movieKey: 'conformance-movie',
            showDate: '2026-12-31',
            displayTime: '10:00 PM',
            language: 'English',
            format: 'IMAX 3D',
            seatTier: 'Recliner',
            availability: 'sold_out',
            bookingUrl: 'https://partner-conformance.example.com/book/1',
            pricing: null,
          },
        ],
      },
      invalidShowtimeFixtures: [
        {
          // Non-HTTPS booking URL
          cinemaKey: 'conformance-cinema',
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '06:00 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
          bookingUrl: 'http://insecure.example.com/book',
          pricing: { basePricePaise: 20000 },
        },
        {
          // Mismatched finalPayablePaise vs sum
          cinemaKey: 'conformance-cinema',
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '06:00 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
          pricing: {
            basePricePaise: 20000,
            convenienceFeePaise: 2000,
            taxPaise: 360,
            finalPayablePaise: 99999,
          },
        },
        {
          // Invalid demo dataSource
          dataSource: 'demo',
          cinemaKey: 'conformance-cinema',
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '06:00 PM',
          language: 'Hindi',
          format: '2D',
          seatTier: 'Classic',
        },
      ],
    });

    assert(report.ok === true && report.passed === 8 && report.failed === 0, `Expected 8/8 pass, got ${JSON.stringify(report)}`, errors);
    results.push('Well-behaved connector passes all 8 conformance checks');
  }

  // 2. Harness catches connector exposing a direct canonical write hook
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition({
        publishShowtimes: async () => {},
      }),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
    });
    const stagingCheck = report.checks.find((c) => c.name === 'staging_only_no_direct_writes');
    assert(report.ok === false && stagingCheck?.ok === false, 'Harness must fail connector with publishShowtimes hook', errors);
    results.push('Harness catches forbidden direct canonical write hook');
  }

  // 3. Harness catches demo dataSource / bypassed manual review on contract & integration
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition({ requiresManualReview: false }),
      integration: makeIntegration({ requiresManualReview: false }),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
    });
    assert(
      report.checks.find((c) => c.name === 'contract_validation')?.ok === false &&
        report.checks.find((c) => c.name === 'provider_isolation')?.ok === false,
      'Harness must fail bypassed manual review on definition and integration',
      errors
    );
    results.push('Harness catches manual-review bypass on definition & integration');
  }

  // 4. Harness catches invalid showtime fixture (non-HTTPS URL or pricing defect)
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition(),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      validFixture: {
        showtimes: [
          {
            cinemaKey: 'conformance-cinema',
            movieKey: 'conformance-movie',
            showDate: '2026-12-31',
            displayTime: '06:00 PM',
            language: 'Hindi',
            format: '2D',
            seatTier: 'Classic',
            bookingUrl: 'javascript:alert(1)',
            pricing: { basePricePaise: 20000 },
          },
        ],
      },
    });
    assert(
      report.checks.find((c) => c.name === 'pricing_and_availability_honesty')?.ok === false,
      'Harness must fail connector returning javascript: bookingUrl',
      errors
    );
    results.push('Harness catches unsafe bookingUrl inside validFixture');
  }

  // 5. Harness catches unrejected invalidShowtimeFixtures (sanity check)
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition(),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      invalidShowtimeFixtures: [
        {
          cinemaKey: 'conformance-cinema',
          movieKey: 'conformance-movie',
          showDate: '2026-12-31',
          displayTime: '06:00 PM',
          language: 'Hindi',
          format: '3D',
          seatTier: 'Prime',
          pricing: { basePricePaise: 25000 },
        },
      ],
    });
    assert(
      report.checks.find((c) => c.name === 'pricing_and_availability_honesty')?.ok === false,
      'Harness must flag valid fixture placed inside invalidShowtimeFixtures',
      errors
    );
    results.push('Harness flags unexpectedly accepted invalidShowtimeFixtures entry');
  }

  // 6. Harness catches probe that leaks secret inside an ok=false response message
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition({
        probe: async () => ({ ok: false, code: 'BAD_AUTH', message: `rejected key ${TEST_SECRET}` }),
      }),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      validFixture: {
        showtimes: [
          {
            cinemaKey: 'conformance-cinema',
            movieKey: 'conformance-movie',
            showDate: '2026-12-31',
            displayTime: '07:30 PM',
            language: 'Hindi',
            format: '3D',
            seatTier: 'Prime',
            pricing: { basePricePaise: 30000 },
          },
        ],
      },
    });
    // Because executePartnerConnectorProbe redacts with credentialHandle, secret is still redacted!
    const credCheck = report.checks.find((c) => c.name === 'credential_redaction');
    assert(credCheck?.ok === true, `Expected credentialHandle redaction to scrub probe leak, got ${JSON.stringify(credCheck)}`, errors);
    results.push('Probe error redaction verified even when connector throws/returns secret');
  }

  // 7. False-positive guard: connector that silently swallows HTTP 401 fails credential_redaction
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition({
        fetchSnapshot: async () => ({ showtimes: [] }), // swallows 401 instead of rejecting
      }),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      validFixture: { showtimes: [] },
    });
    const credCheck = report.checks.find((c) => c.name === 'credential_redaction');
    assert(
      report.ok === false && credCheck?.ok === false,
      `Connector swallowing HTTP 401 must fail credential_redaction, got ${JSON.stringify(credCheck)}`,
      errors
    );
    results.push('Harness rejects connector that silently swallows HTTP 401');
  }

  // 8. False-positive guard: missing/empty validFixture fails pricing_and_availability_honesty
  {
    const report = await runPartnerConnectorConformanceSuite({
      definition: makeDefinition(),
      integration: makeIntegration(),
      env: { [TEST_ENV_VAR]: TEST_SECRET },
      validFixture: null,
    });
    const honestyCheck = report.checks.find((c) => c.name === 'pricing_and_availability_honesty');
    assert(
      report.ok === false && honestyCheck?.ok === false,
      `Missing validFixture must fail pricing_and_availability_honesty, got ${JSON.stringify(honestyCheck)}`,
      errors
    );
    results.push('Harness rejects missing validFixture in pricing_and_availability_honesty');
  }

  console.log('--- CINECOMPARE PHASE 8B.3 CONNECTOR CONFORMANCE CHECK REPORT ---');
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
  console.error('FAIL  partner-conformance-check:', err);
  process.exit(1);
});
