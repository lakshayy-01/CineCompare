# CineCompare PostgreSQL 16+ Database Foundation

Phase 6C introduces an **optional, server-only** PostgreSQL 16+ database layer using **Plain SQL + `pg`**.

> **Demo mode remains the default.** The Vite frontend continues running with `VITE_DATA_ADAPTER_MODE=demo` and `server/cinemaProxySkeleton.mjs` continues returning `501 PROVIDER_NOT_CONFIGURED` unless `DATABASE_URL` is explicitly configured server-side.

## Schema Design Highlights
- **Surrogate `UUID` PKs + source-scoped natural keys:** `cities(city_key, data_source)`, `movies(slug, data_source)`, `cinemas(cinema_key, data_source)`, and `showtimes(slot_key, data_source)` let `demo` and future `provider` datasets coexist with **zero ID collisions**.
- **Engine-enforced composite foreign keys (PostgreSQL 15+):**
  - `localities(city_id, data_source) → cities(id, data_source)`
  - `cinemas(locality_id, city_id, data_source) → localities(id, city_id, data_source) ON DELETE SET NULL (locality_id)`
  - `showtimes(cinema_id, city_id, data_source) → cinemas(id, city_id, data_source)`
  - `showtimes(movie_id, data_source) → movies(id, data_source)`
  - `showtimes(sync_run_id, data_source) → sync_runs(id, data_source) ON DELETE SET NULL (sync_run_id)`
- **Integer paise monetary storage:** All prices, fees, and taxes are stored as non-negative integer paise (`₹240 = 24000`) with `CHECK (final_payable_paise = base_price_paise + convenience_fee_paise + tax_paise)`.
- **Strict source separation:** `CHECK ((data_source = 'demo') = is_demo)` on every core table; repository queries filter strictly by `CINECOMPARE_DB_DATA_SCOPE` (`demo` | `provider`) and **never** fall back between scopes.
- **No user, auth, booking, or payment tables.**

## Environment Variables (Server-Only — Never Put in `VITE_*`)
```bash
DATABASE_URL=postgres://<user>:<password>@127.0.0.1:5432/cinecompare
CINECOMPARE_DB_DATA_SCOPE=demo
CINECOMPARE_STALE_AFTER_MINUTES=360
```

## Commands
```bash
# 1. Apply migrations (transactional with SHA-256 checksum tracking)
npm run db:migrate

# 2. Seed illustrative demo data ONLY (idempotent, logs to sync_runs)
npm run db:seed:demo

# Optional: reset demo rows ONLY (never touches data_source='provider')
node server/db/seedDemo.mjs --reset-demo

# 3. Run static schema checks + live Postgres tests (when DATABASE_URL is set)
npm run test:db
```

## Production Least-Privilege Roles (Recommended)
- `cinecompare_reader`: `SELECT` only on domain tables (used by read API).
- `cinecompare_sync`: `SELECT`, `INSERT`, `UPDATE`, `DELETE` on domain tables & `sync_runs` (used only by offline/worker sync jobs).

## Known Tradeoff
`provider_external_ids.internal_id` is polymorphic across 5 entity tables, so PostgreSQL cannot enforce a single native FK on it. Transactional sync writes + the orphan-ID check in `tests/db-schema-check.mjs` verify integrity.
