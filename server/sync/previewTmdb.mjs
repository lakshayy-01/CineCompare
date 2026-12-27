import {
  createTmdbMetadataConnector,
  TmdbConfigError,
} from './connectors/tmdbConnector.mjs';
import { sanitizeErrorMessage } from './contracts.mjs';

/**
 * Server-only CLI preview for TMDB movie metadata (NO PostgreSQL required).
 * Disabled cleanly unless TMDB_API_READ_TOKEN and TMDB_COMMERCIAL_LICENSE_VERIFIED=true
 * are configured in your private server environment. Never prints credentials.
 */
async function main() {
  const connector = createTmdbMetadataConnector();
  const status = connector.isConfigured();

  if (!status.configured) {
    console.error(`[preview:tmdb] ${status.code}: ${status.message}`);
    process.exit(1);
  }

  console.log('[preview:tmdb] Fetching TMDB metadata preview (server-only, no DB writes)...');
  const catalog = await connector.fetchMovieCatalog();

  const summary = {
    providerName: catalog.providerName,
    dataSource: catalog.dataSource,
    isDemo: catalog.isDemo,
    fetchedAt: catalog.fetchedAt,
    isStale: false,
    attributionText: catalog.attributionText,
    attributionUrl: catalog.attributionUrl,
    movieCount: catalog.movies.length,
    duplicatesSkipped: catalog.duplicatesSkipped,
    invalidCount: catalog.invalidRecords.length,
    sampleMovies: catalog.movies.slice(0, 5).map((m) => ({
      externalId: m.externalId,
      title: m.title,
      releaseDate: m.releaseDate,
      primaryLanguage: m.primaryLanguage,
      genres: m.genres,
      durationMinutes: m.durationMinutes,
      certification: m.certification,
      hasPoster: Boolean(m.posterUrl),
      hasBackdrop: Boolean(m.backdropUrl),
    })),
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  if (err instanceof TmdbConfigError) {
    console.error(`[preview:tmdb] ${err.code}: ${err.message}`);
  } else {
    console.error('[preview:tmdb] ERROR:', sanitizeErrorMessage(err?.message ?? 'Preview failed.'));
  }
  process.exit(1);
});
