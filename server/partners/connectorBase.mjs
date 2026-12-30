import { resolvePartnerCredentialHandle } from './credentials.mjs';
import { createPartnerHttpClient, PartnerHttpError } from './outboundHttp.mjs';
import { createRateLimiter } from '../sync/rateLimiter.mjs';

export const PARTNER_CONNECTOR_CONTRACT_VERSION = '1.0';
const PROVIDER_NAME_RE = /^[a-z][a-z0-9_-]{2,63}$/;
const RESERVED_PROVIDER_NAMES = new Set(['demo', 'tmdb', 'cinecompare-demo']);
const ALLOWED_MODES = new Set(['manual_portal', 'pull_api', 'webhook_push']);

export class PartnerConnectorError extends Error {
  constructor(code, message, { retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'PartnerConnectorError';
    this.code = code;
    this.retryable = Boolean(retryable);
    if (cause) this.cause = cause;
  }
}

/**
 * Validates a reusable authorized cinema partner connector definition before
 * registering or executing it. Enforces provider-only isolation and mandatory
 * manual review (never bypasses review or claims demo data source).
 */
export function validatePartnerConnectorDefinition(definition) {
  if (!definition || typeof definition !== 'object') {
    throw new PartnerConnectorError('INVALID_CONNECTOR', 'Partner connector definition must be an object.');
  }
  const providerName = typeof definition.providerName === 'string' ? definition.providerName.trim() : '';
  if (!PROVIDER_NAME_RE.test(providerName)) {
    throw new PartnerConnectorError(
      'INVALID_PROVIDER_NAME',
      'Connector providerName must match ^[a-z][a-z0-9_-]{2,63}$.'
    );
  }
  if (RESERVED_PROVIDER_NAMES.has(providerName)) {
    throw new PartnerConnectorError(
      'RESERVED_PROVIDER_NAME',
      `Connector providerName "${providerName}" is reserved and cannot be registered as a partner connector.`
    );
  }
  if (definition.dataSource !== 'provider') {
    throw new PartnerConnectorError(
      'INVALID_DATA_SOURCE',
      `Partner connector "${providerName}" must declare dataSource="provider".`
    );
  }
  if (typeof definition.displayName !== 'string' || !definition.displayName.trim()) {
    throw new PartnerConnectorError(
      'INVALID_DISPLAY_NAME',
      `Partner connector "${providerName}" requires a non-empty displayName.`
    );
  }
  if (!ALLOWED_MODES.has(definition.integrationMode)) {
    throw new PartnerConnectorError(
      'INVALID_INTEGRATION_MODE',
      `Partner connector "${providerName}" has unsupported integrationMode "${definition.integrationMode}".`
    );
  }
  if (definition.requiresManualReview !== true) {
    throw new PartnerConnectorError(
      'MANUAL_REVIEW_REQUIRED',
      `Partner connector "${providerName}" must enforce requiresManualReview=true.`
    );
  }
  if (!definition.capabilities || typeof definition.capabilities !== 'object') {
    throw new PartnerConnectorError(
      'INVALID_CAPABILITIES',
      `Partner connector "${providerName}" requires a capabilities object.`
    );
  }
  if (typeof definition.probe !== 'function') {
    throw new PartnerConnectorError(
      'MISSING_PROBE_FN',
      `Partner connector "${providerName}" must implement probe({ httpClient, integration, credentialHandle, signal }).`
    );
  }
  if (definition.capabilities.hasShowtimes === true && typeof definition.fetchSnapshot !== 'function') {
    throw new PartnerConnectorError(
      'MISSING_FETCH_SNAPSHOT',
      `Partner connector "${providerName}" declares hasShowtimes=true and must implement fetchSnapshot().`
    );
  }
  if (
    definition.fetchSnapshot !== undefined &&
    definition.fetchSnapshot !== null &&
    typeof definition.fetchSnapshot !== 'function'
  ) {
    throw new PartnerConnectorError(
      'INVALID_FETCH_SNAPSHOT',
      `Partner connector "${providerName}" fetchSnapshot must be a function.`
    );
  }
  return true;
}

/**
 * Explicit in-memory registry of authorized cinema partner connectors.
 * Intentionally ships EMPTY by default — never registers fake live partner APIs.
 */
export function createPartnerConnectorRegistry() {
  const connectors = new Map();

  function register(definition) {
    validatePartnerConnectorDefinition(definition);
    if (connectors.has(definition.providerName)) {
      throw new PartnerConnectorError(
        'CONNECTOR_ALREADY_REGISTERED',
        `Partner connector "${definition.providerName}" is already registered.`
      );
    }
    const frozen = Object.freeze({
      contractVersion: PARTNER_CONNECTOR_CONTRACT_VERSION,
      providerName: definition.providerName,
      displayName: definition.displayName.trim(),
      dataSource: 'provider',
      integrationMode: definition.integrationMode,
      requiresManualReview: true,
      capabilities: Object.freeze({ ...definition.capabilities }),
      probe: definition.probe,
      fetchSnapshot: definition.fetchSnapshot ?? null,
    });
    connectors.set(frozen.providerName, frozen);
    return frozen;
  }

  function get(providerName) {
    return connectors.get(providerName) ?? null;
  }

  function has(providerName) {
    return connectors.has(providerName);
  }

  function list() {
    return [...connectors.values()].map((c) => ({
      contractVersion: c.contractVersion,
      providerName: c.providerName,
      displayName: c.displayName,
      dataSource: c.dataSource,
      integrationMode: c.integrationMode,
      requiresManualReview: true,
      capabilities: { ...c.capabilities },
    }));
  }

  return Object.freeze({ register, get, has, list });
}

/**
 * Executes a registered connector's connectivity probe through the hardened outbound
 * HTTPS client. Honestly returns NO_LIVE_CONNECTOR_REGISTERED when no authorized
 * connector is registered for the integration's providerName.
 */
export async function executePartnerConnectorProbe({
  registry,
  integration,
  credentialHandle,
  timeoutMs,
  httpClientOptions = {},
  signal = undefined,
}) {
  const definition = registry?.get?.(integration?.providerName);
  if (!definition) {
    return {
      ok: false,
      code: 'NO_LIVE_CONNECTOR_REGISTERED',
      message:
        'Config and server-side credentials are valid, but no authorized live connector is registered for this provider yet.',
    };
  }

  if (definition.integrationMode !== integration.integrationMode) {
    return {
      ok: false,
      code: 'CONNECTOR_MODE_MISMATCH',
      message: `Registered connector expects mode "${definition.integrationMode}", got "${integration.integrationMode}".`,
    };
  }

  try {
    let httpClient = null;
    if (integration.integrationMode === 'pull_api') {
      httpClient = createPartnerHttpClient({
        ...httpClientOptions,
        baseUrl: integration.baseUrl,
        credentialHandle,
        timeoutMs: timeoutMs ?? integration.timeoutMs,
      });
    }

    const res = await definition.probe({
      httpClient,
      integration,
      credentialHandle,
      signal,
    });
    if (res?.ok === true) {
      return {
        ok: true,
        code: String(res.code ?? 'PROBE_SUCCEEDED').slice(0, 80),
        message: credentialHandle.redact(res.message ?? 'Authorized partner probe succeeded.'),
      };
    }
    return {
      ok: false,
      code: String(res?.code ?? 'PROBE_FAILED').slice(0, 80),
      message: credentialHandle.redact(res?.message ?? 'Partner connectivity probe failed.'),
    };
  } catch (err) {
    if (err instanceof PartnerHttpError) {
      return {
        ok: false,
        code: err.code,
        message: credentialHandle.redact(err.message),
      };
    }
    return {
      ok: false,
      code: String(err?.code ?? 'PROBE_ERROR').slice(0, 80),
      message: credentialHandle.redact(err?.message ?? 'Partner connector probe failed.'),
    };
  }
}

/**
 * Adapts a registered partner connector + DB integration config row into a
 * `server/sync/contracts.mjs` connector ready for `runProviderSync()` in `runner.mjs`.
 *
 * Security & honesty guarantees:
 * - Enforces commercialAgreementVerified, requiresManualReview, and server-side credentials.
 * - Spaces outbound calls via `createRateLimiter` derived from `maxRequestsPerMinute`.
 * - Redacts secrets from every thrown error before `runProviderSync()` persists `sync_runs`.
 */
export function createPartnerSyncAdapter({
  definition,
  integration,
  env = process.env,
  httpClientOptions = {},
  rateLimiter = null,
} = {}) {
  validatePartnerConnectorDefinition(definition);

  if (!integration || typeof integration !== 'object') {
    throw new PartnerConnectorError('INVALID_INTEGRATION', 'Integration config is required.');
  }
  if (integration.providerName !== definition.providerName) {
    throw new PartnerConnectorError(
      'PROVIDER_MISMATCH',
      `Integration provider "${integration.providerName}" does not match connector "${definition.providerName}".`
    );
  }
  if (integration.dataSource !== 'provider') {
    throw new PartnerConnectorError(
      'INVALID_DATA_SOURCE',
      'Partner sync adapters may only run with dataSource="provider".'
    );
  }
  if (integration.requiresManualReview !== true) {
    throw new PartnerConnectorError(
      'MANUAL_REVIEW_REQUIRED',
      'Manual review cannot be bypassed by partner sync adapters.'
    );
  }
  if (typeof definition.fetchSnapshot !== 'function') {
    throw new PartnerConnectorError(
      'MISSING_FETCH_SNAPSHOT',
      `Partner connector "${definition.providerName}" does not implement fetchSnapshot().`
    );
  }

  // Freeze a shallow snapshot so callers cannot mutate gates/baseUrl after adapter creation
  const frozenIntegration = Object.freeze({ ...integration });

  const maxRpm = Number(frozenIntegration.maxRequestsPerMinute);
  const minIntervalMs =
    Number.isFinite(maxRpm) && maxRpm > 0 ? Math.ceil(60_000 / Math.min(600, maxRpm)) : 2000;
  const limiter = rateLimiter ?? createRateLimiter({ minIntervalMs });

  return Object.freeze({
    providerName: definition.providerName,
    dataSource: 'provider',
    displayName: frozenIntegration.displayName ?? definition.displayName,
    capabilities: { ...definition.capabilities },
    ttlMinutes: Number(frozenIntegration.pollIntervalMinutes ?? 60),
    isEnabled: Boolean(frozenIntegration.isEnabled && frozenIntegration.commercialAgreementVerified),
    attributionText: `Authorized partner data (${frozenIntegration.displayName ?? definition.displayName}) — manual review required.`,
    attributionUrl: null,
    async fetchSnapshot({ cursor = null, signal = undefined } = {}) {
      if (!frozenIntegration.commercialAgreementVerified) {
        throw new PartnerConnectorError(
          'COMMERCIAL_AGREEMENT_UNVERIFIED',
          'Sync blocked: commercial agreement is not verified for this partner integration.',
          { retryable: false }
        );
      }
      if (!frozenIntegration.isEnabled) {
        throw new PartnerConnectorError(
          'INTEGRATION_DISABLED',
          'Sync blocked: partner integration is disabled.',
          { retryable: false }
        );
      }

      const credentialHandle = resolvePartnerCredentialHandle(frozenIntegration, env);
      if (!credentialHandle.ok) {
        throw new PartnerConnectorError(
          credentialHandle.status.code,
          'Sync blocked: required server-side partner credentials are not configured.',
          { retryable: false }
        );
      }

      let httpClient = null;
      if (frozenIntegration.integrationMode === 'pull_api') {
        httpClient = createPartnerHttpClient({
          ...httpClientOptions,
          baseUrl: frozenIntegration.baseUrl,
          credentialHandle,
          timeoutMs: frozenIntegration.timeoutMs,
        });
      }

      await limiter.wait(signal);

      try {
        const snapshot = await definition.fetchSnapshot({
          httpClient,
          integration: frozenIntegration,
          credentialHandle,
          cursor,
          signal,
        });
        if (!snapshot || typeof snapshot !== 'object') {
          throw new PartnerConnectorError(
            'INVALID_SNAPSHOT',
            'Partner connector returned an empty or invalid snapshot.',
            { retryable: false }
          );
        }
        if (
          (snapshot.dataSource !== undefined && snapshot.dataSource !== 'provider') ||
          snapshot.isDemo === true
        ) {
          throw new PartnerConnectorError(
            'INVALID_DATA_SOURCE',
            'Partner connector snapshot cannot declare demo dataSource or isDemo=true.',
            { retryable: false }
          );
        }
        return {
          ...snapshot,
          dataSource: 'provider',
          isDemo: false,
          requiresManualReview: true,
        };
      } catch (err) {
        const safeMsg = credentialHandle.redact(err?.message ?? 'Partner sync snapshot failed.');
        if (err?.name === 'AbortError') throw err;
        if (err instanceof PartnerHttpError || err instanceof PartnerConnectorError) {
          throw new PartnerConnectorError(err.code, safeMsg, {
            retryable: err.retryable,
            cause: err,
          });
        }
        throw new PartnerConnectorError('PARTNER_SYNC_ERROR', safeMsg, {
          retryable: Boolean(err?.retryable),
          cause: err,
        });
      }
    },
  });
}
