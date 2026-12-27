import { createDbPool, describeDbTarget } from '../db/client.mjs';
import {
  createTmdbMetadataConnector,
  TmdbConfigError,
} from './connectors/tmdbConnector.mjs';
import { sanitizeErrorMessage } from './contracts.mjs';
import {
  createPostgresMetadataStore,
  syncMetadataProvider,
  validateProviderMovieRecord,
} from './metadataStore.mjs';

/**
 * Parses CLI flags for TMDB metadata sync cleanly with bounded pagination (1..5).
 */
export function parseTmdbSyncArgs(argv = [], env = process.env) {
  const dryRun = argv.includes('--dry-run');
  const enrichArg = argv.includes('--enrich-details');
  const noEnrichArg = argv.includes('--no-enrich-details');
  const pagesArg = argv.find((arg) => arg.startsWith('--pages='));

  const envPages = env.TMDB_MAX_PAGES ? Number(env.TMDB_MAX_PAGES) : 1;
  const rawPages = pagesArg ? Number(pagesArg.split('=')[1]) : envPages;
  const maxPages =
    Number.isInteger(rawPages) && rawPages > 0 ? Math.min(5, rawPages) : 1;

  const enrichDetails = enrichArg
    ? true
    : noEnrichArg
      ? false
      : String(env.TMDB_ENRICH_DETAILS ?? '').trim().toLowerCase() === 'true';

  return { dryRun, maxPages, enrichDetails };
}

/**
 * Runs TMDB metadata sync in either:
 * - dry-run mode: fetches & validates without touching PostgreSQL (no DATABASE_URL needed)
 * - sync mode: idempotently upserts data_source='provider' rows via metadataStore
 *
 * NEVER prints credentials, NEVER modifies demo records, and NEVER deletes
 * existing valid metadata when a refresh fails.
 */
export async function runTmdbSyncCli({
  argv = [],
  env = process.env,
  connectorFactory = createTmdbMetadataConnector,
  poolFactory = createDbPool,
  storeFactory = createPostgresMetadataStore,
} = {}) {
  const opts = parseTmdbSyncArgs(argv, env);
  const connector = connectorFactory({
    env,
    maxPages: opts.maxPages,
    enrichDetails: opts.enrichDetails,
  });

  const cfg = connector.isConfigured();
  if (!cfg.configured) {
    throw new TmdbConfigError(cfg.code, cfg.message);
  }

  // Dry-run mode validates incoming metadata without requiring or connecting to PostgreSQL.
  if (opts.dryRun) {
    const catalog = await connector.fetchMovieCatalog();
    const valid = [];
    const skipped = [];
    const seenExternalIds = new Set();

    for (const movie of catalog.movies) {
      const check = validateProviderMovieRecord(movie);
      if (!check.valid) {
        skipped.push({
          externalId: movie?.externalId ?? null,
          movieKey: movie?.movieKey ?? null,
          reason: check.reason,
        });
        continue;
      }
      if (seenExternalIds.has(movie.externalId)) continue;
      seenExternalIds.add(movie.externalId);
      valid.push(movie);
    }

    const invalidCount = catalog.invalidRecords?.length ?? 0;
    const status =
      invalidCount === 0 && skipped.length === 0
        ? 'succeeded'
        : valid.length === 0 && invalidCount > 0
          ? 'failed'
          : 'partial';

    return {
      mode: 'dry-run',
      status,
      providerName: catalog.providerName,
      dataSource: 'provider',
      isDemo: false,
      maxPages: opts.maxPages,
      enrichDetails: opts.enrichDetails,
      fetchedAt: catalog.fetchedAt,
      attributionText: catalog.attributionText,
      attributionUrl: catalog.attributionUrl,
      recordsRead: catalog.movies.length + invalidCount + (catalog.duplicatesSkipped ?? 0),
      recordsUpserted: 0,
      wouldUpsert: valid.length,
      skippedCount: skipped.length,
      duplicatesSkipped: catalog.duplicatesSkipped ?? 0,
      invalidCount,
      errorCount: invalidCount,
    };
  }

  // Sync mode requires DATABASE_URL explicitly configured server-side.
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is required for TMDB sync mode. Use --dry-run to validate metadata without PostgreSQL.'
    );
  }

  const pool = poolFactory({ connectionString });
  try {
    const store = storeFactory(pool);
    const result = await syncMetadataProvider({ connector, store });
    return {
      mode: 'sync',
      status: result.status,
      syncRunId: result.syncRunId,
      target: describeDbTarget(connectionString),
      providerName: result.providerName,
      dataSource: 'provider',
      isDemo: false,
      targetTable: result.targetTable ?? 'provider_movie_metadata',
      requiresManualReview: result.requiresManualReview ?? true,
      maxPages: opts.maxPages,
      enrichDetails: opts.enrichDetails,
      fetchedAt: result.fetchedAt,
      attributionText: result.attributionText,
      attributionUrl: result.attributionUrl,
      recordsRead: result.recordsRead,
      recordsUpserted: result.recordsUpserted,
      skippedCount: result.skippedIncomplete.length,
      duplicatesSkipped: result.duplicatesSkipped,
      invalidCount: result.invalidRecords.length,
      errorCount: result.invalidRecords.length,
    };
  } finally {
    await pool.end();
  }
}

async function main() {
  const summary = await runTmdbSyncCli({ argv: process.argv.slice(2), env: process.env });
  console.log(JSON.stringify(summary, null, 2));
  if (summary.status === 'failed') {
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    if (err instanceof TmdbConfigError) {
      console.error(`[sync:tmdb] ${err.code}: ${err.message}`);
    } else {
      console.error('[sync:tmdb] ERROR:', sanitizeErrorMessage(err?.message ?? 'TMDB sync failed.'));
    }
    process.exit(1);
  });
}
