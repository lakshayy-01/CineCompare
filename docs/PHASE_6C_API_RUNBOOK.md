# Phase 6C-A — Backend API Runbook

This repository already contains a read-only Node.js API proxy and a PostgreSQL repository layer. Phase 6C-A makes the existing backend easier to start and verify; it does not turn on ticket booking or connect a cinema partner.

## Start locally

Terminal 1 — frontend:

```bash
npm install
npm run dev
```

Terminal 2 — API proxy:

```bash
npm run server
```

The proxy listens on `http://127.0.0.1:8787` by default.

Check health:

```bash
curl -i http://127.0.0.1:8787/api/health
```

Without a database, health should report an unconfigured proxy skeleton and supported data endpoints should return HTTP 501. This is intentional; do not interpret 501 as live cinema connectivity.

## Optional local PostgreSQL mode

Only configure this when a local PostgreSQL instance is intentionally available. Keep the URL in a server-side environment variable; never add it to a `VITE_*` variable or commit secrets.

```bash
export DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/cinecompare'
export CINECOMPARE_DB_DATA_SCOPE=demo
npm run db:migrate
npm run db:seed:demo
npm run server
```

The default data scope is `demo`. The backend deliberately keeps `demo` and `provider` records separate. Do not set scope to `provider` until authorized partner data has been onboarded and validated.

## Useful environment variables

| Variable | Default | Purpose |
|---|---|---|
| `CINECOMPARE_PROXY_PORT` | `8787` | API listen port |
| `CINECOMPARE_ALLOWED_ORIGIN` | `http://localhost:5173` | Allowed browser origin |
| `CINECOMPARE_DB_DATA_SCOPE` | `demo` | Strict database data scope |
| `CINECOMPARE_RATE_LIMIT_MAX` | `120` | Requests per peer per window |
| `CINECOMPARE_RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window |
| `CINECOMPARE_TRUSTED_PROXY_IPS` | empty | Explicit trusted reverse-proxy IP allowlist |

## Read-only API endpoints

- `GET /api/health`
- `GET /api/cities`
- `GET /api/dates`
- `GET /api/movies`
- `GET /api/movies/:slug`
- `GET /api/cinemas?cityId=...`
- `GET /api/cinemas/:id`
- `GET /api/cinemas/:id/showtimes?dateKey=YYYY-MM-DD`
- `GET /api/showtimes?movieId=...&cityId=...&dateKey=YYYY-MM-DD`
- `GET /api/city-showtimes?cityId=...&dateKey=YYYY-MM-DD`
- `GET /api/deals?cityId=...`
- `GET /api/search?cityId=...&q=...`

The proxy intentionally rejects non-GET methods. Booking, seat holds, payments, refunds, and cancellations are not implemented.

## Validation before merging

Run locally:

```bash
npm test
npm run test:db
npm run test:sync
npm run build
```

If no PostgreSQL test database is available, report that DB integration tests were not run; do not claim a database-backed smoke test passed.

## Partner integration gate

A real cinema provider adapter requires official documentation, written authorization, sandbox credentials, rate limits, data-use terms, and confirmed booking/hold/cancellation semantics. Until those exist, keep the demo adapter active and do not present demo showtimes as live availability.
