# TMDB Metadata Provider Setup (Server-Only)

CineCompare's TMDB connector (`server/sync/connectors/tmdbConnector.mjs`) is **prepared but disabled by default**. It provides **movie metadata only** (title, overview, release date, genres, poster/backdrop paths, original language, external TMDB ID).

> **Important:** TMDB does **not** supply cinema showtimes, auditorium schedules, ticket prices, convenience fees, taxes, or booking availability.

---

## 1. Requesting TMDB API Access
1. Create an account at [themoviedb.org](https://www.themoviedb.org/).
2. Open **Settings → API** and submit an API request describing your application accurately.
3. Wait for approval and retrieve your **v4 API Read Access Token** (`TMDB_API_READ_TOKEN`).
4. **Never** commit this token to Git, paste it in chat, or place it in any `VITE_*` frontend variable.

---

## 2. Commercial Licensing Verification (Mandatory Before Monetization)
- TMDB's standard developer API key is for **non-commercial use only**.
- Having a working API token does **not** automatically grant commercial-use rights.
- Before using TMDB data in a commercial, ad-supported, subscription, or revenue-generating product, contact TMDB (`sales@themoviedb.org`) to confirm or obtain a written commercial license.
- The connector enforces a server-side safeguard: live calls remain disabled until **both** `TMDB_API_READ_TOKEN` is set **and** `TMDB_COMMERCIAL_LICENSE_VERIFIED=true` is explicitly configured after verifying licensing.

---

## 3. Required Attribution
Whenever TMDB metadata is displayed in any user-facing UI, you must display:
- The TMDB logo (following TMDB brand guidelines).
- Exact notice text:
  > *"This product uses the TMDB API but is not endorsed or certified by TMDB."*

The connector attaches both `attributionText` and `attributionUrl` (`https://www.themoviedb.org/`) in `sourceMeta` and stores them in `provider_registry`.

---

## 4. Server-Side Environment Configuration
Add these variables **only** in your server environment / secret manager (never in frontend builds or committed `.env` files):

```bash
TMDB_API_READ_TOKEN=<your_authorized_server_side_v4_token>
TMDB_API_BASE_URL=https://api.themoviedb.org/3
TMDB_IMAGE_BASE_URL=https://image.tmdb.org/t/p
TMDB_COMMERCIAL_LICENSE_VERIFIED=true
# Optional preview tuning (defaults shown)
TMDB_REGION=IN
TMDB_LANGUAGE=en-IN
TMDB_MAX_PAGES=1
TMDB_ENRICH_DETAILS=false
```

---

## 4A. Metadata-Only Preview (No PostgreSQL Required)
Once your private server environment has `TMDB_API_READ_TOKEN` and `TMDB_COMMERCIAL_LICENSE_VERIFIED=true`:

```bash
# CLI summary preview (no database writes, token never printed)
npm run preview:tmdb

# Proxy preview route (strictly read-only metadata with TTL cache)
node server/cinemaProxySkeleton.mjs
curl http://127.0.0.1:8787/api/preview/tmdb/movies
```

- Returns HTTP `501` if credentials or licensing verification are missing.
- Never falls back to demo data and never serves a failed refresh as fresh `200` data (`503` / `502` / `504` / `429` returned with `isStale: true` and previous `fetchedAt` if any).
- Exact Indian CBFC labels (`U`, `UA`, `U/A`, `UA 7+`, `UA 13+`, `UA 16+`, `A`, `S`) from `iso_3166_1 === 'IN'` are preserved verbatim with **no** equivalence mapping; unknown or non-Indian labels remain `null`.
- Does **not** activate live TMDB data in the production frontend UI.

---

## 4B. Database Migrations `004`–`006` & TMDB Metadata Sync CLI
After applying PostgreSQL Migrations `001`–`006` (`npm run db:migrate`):

- **Migration `004_provider_movie_metadata.sql`** creates the isolated `provider_movie_metadata` table (does **not** touch canonical `movies`).
- **Migration `005_provider_movie_match_reviews.sql`** creates `provider_movie_match_reviews` requiring explicit human review (`server/providers/tmdb/matching.mjs`) before linking external metadata to provider-sourced canonical `movies`.
- **Migration `006_provider_metadata_nullability.sql`** (renumbered from `004` during reconciliation) widens `movies.certification` to the exact 8 verified Indian CBFC labels (`U`, `UA`, `U/A`, `UA 7+`, `UA 13+`, `UA 16+`, `A`, `S`) with zero normalization/equivalence mapping, and permits `NULL` `duration_minutes` / `certification` **only** for `data_source = 'provider'`. Demo rows remain strictly `NOT NULL`.
- **Dry-run (no PostgreSQL required, never prints tokens):**
  ```bash
  npm run sync:tmdb -- --dry-run --pages=1
  ```
- **Sync into isolated `provider_movie_metadata` (never writes directly to canonical `movies`):**
  ```bash
  DATABASE_URL=postgres://... npm run sync:tmdb -- --pages=2
  # Optional detail enrichment (bounded pages 1..5):
  DATABASE_URL=postgres://... npm run sync:tmdb -- --pages=1 --enrich-details
  ```
- Enriched optional metadata (`rating`, `certification`, `durationMinutes`, `tagline`, `director`, `cast`, `movieKey`, `slug`, `releaseStatus`, `posterUrl`, `backdropUrl`) is merged non-destructively inside `provider_movie_metadata.raw_format` JSONB.
- Missing `duration_minutes` / `certification` remain `NULL` (never fabricated).
- Repeated or list-only syncs preserve existing valid detail fields via `COALESCE` / non-empty checks / JSONB merge and **never delete** existing valid metadata when a refresh fails.

---

## 5. Keeping Demo Mode Operational
- Leave `VITE_DATA_ADAPTER_MODE=demo` unchanged for local dev, CI, and static demo previews.
- `server/sync/metadataStore.mjs` writes **strictly** to `provider_movie_metadata` (plus `provider_registry` and `sync_runs` telemetry) — existing demo and canonical `movies` rows are never overwritten and manual review via `provider_movie_match_reviews` is never bypassed.
- `server/sync/metadataStore.mjs` never fabricates missing `duration_minutes`, Indian CBFC `certification`, tagline, director, or cast values. Invalid non-null values (e.g., `<= 0` runtime or unverified certification strings) or non-provider records are rejected before write.

---

## 6. Enabling After Authorization
1. Verify TMDB commercial licensing and obtain an authorized `TMDB_API_READ_TOKEN`.
2. Ensure PostgreSQL Migrations `001`–`006` are applied (`npm run db:migrate`).
3. Validate payloads first with `npm run sync:tmdb -- --dry-run --pages=1`.
4. Run `npm run sync:tmdb -- --pages=1` (with `DATABASE_URL` configured server-side) or invoke `syncMetadataProvider({ connector, store })` inside a scheduled server job.
5. Review ingested rows in `provider_movie_metadata` and approve/reject canonical mappings explicitly via `server/providers/tmdb/matching.mjs`.
6. Confirm `sync_runs` logs `status = 'succeeded'` (or `'partial'`) and `provider_registry` records attribution and `last_success_at` (only updated when clean or at least one record was persisted).
7. Keep automated tests (`npm run test:tmdb`, `npm run test:tmdb-preview`, `npm run test:tmdb-sync`) running strictly with mocked test fixtures — never commit live API responses or tokens.
