# Phase 6D.7A — Backend production readiness

**Status:** Engineering preparation implemented; production launch remains gated.

## Completed in this phase

- The Node.js read-only proxy now applies a configurable per-peer request limit (default: 120 requests per 60 seconds).
- Rate-limit responses use HTTP 429 and include `Retry-After`.
- Request URLs longer than 2,048 characters are rejected before route processing.
- JSON responses include baseline security headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control: no-store`.
- The public health response no longer exposes the database host/database name or raw database initialization error.
- Automated checks cover response headers, rate-limit isolation between direct peers, and oversized URL rejection.
- Rate-limit environment variables are documented in `.env.example`.
- Deployment documentation explains why in-memory rate limiting must be supplemented by platform/WAF controls for multi-instance hosting.

## Configuration

- `CINECOMPARE_RATE_LIMIT_MAX=120`
- `CINECOMPARE_RATE_LIMIT_WINDOW_MS=60000`

Defaults are applied when values are absent or invalid. The current limiter is process-local and uses the direct socket peer address. It intentionally does not trust caller-supplied `X-Forwarded-For`.

## Verified repository safeguards

- Demo mode remains the frontend default.
- The proxy remains read-only and returns 501 for unconfigured data endpoints.
- Demo and provider database scopes remain isolated.
- Database TLS is enforced for remote PostgreSQL hosts unless the connection string explicitly requests `sslmode=disable`; production must not use that override.
- Existing CI runs TypeScript checks, application tests, database schema/integration tests, provider sync tests, TMDB mocked tests, and a demo-mode production build.

## Required before production backend launch

These items require access to the actual hosting account/environment and cannot be truthfully completed from repository changes alone:

1. Confirm the hosting provider, service topology, deployment region, and exact production domain.
2. Configure a single exact `CINECOMPARE_ALLOWED_ORIGIN` for the frontend origin.
3. Configure server-only `DATABASE_URL` in the hosting secret manager; verify TLS certificate validation and least-privilege database access.
4. Run migrations as a controlled release step, not implicitly on every web process startup.
5. Configure automated encrypted backups and complete a restore drill.
6. Configure centralized logs, uptime/health alerts, error alerts, and database capacity monitoring.
7. Add hosting-platform/WAF rate limiting and confirm correct client-IP behavior behind the reverse proxy.
8. Configure HTTPS, DNS, deployment protection, and rollback procedure.
9. Run load, concurrency, and failure-recovery tests against a staging environment.
10. Complete a security review before storing any partner credentials or enabling provider scope.

## Explicitly not enabled

No production deployment, DNS or hosting settings, production database mutation, secrets, paid service, provider integration, live showtimes, seat inventory, ticket prices, booking, or payment flow was changed or enabled.

## Exit criteria

The repository-side hardening is ready for review. Production readiness is not certified until all environment-dependent launch gates above are evidenced in the actual hosting platform and staging environment.
