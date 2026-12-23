# Phase 6D.7A — Backend production readiness

**Status:** Engineering preparation implemented; production launch remains gated.

## Completed in this phase

- The Node.js read-only proxy now applies a configurable per-peer request limit (default: 120 requests per 60 seconds).
- Rate-limit responses use HTTP 429 and include `Retry-After`.
- Request URLs longer than 2,048 characters are rejected before route processing.
- JSON responses include baseline security headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Cache-Control: no-store`.
- The public health response no longer exposes the database host/database name or raw database initialization error.
- Automated checks cover response headers, rate-limit isolation between direct peers and trusted reverse-proxy clients, untrusted forwarded-header spoofing, preflight handling, and oversized URL rejection.
- Rate-limit environment variables, including the optional exact trusted-proxy IP allowlist, are documented in `.env.example`.
- CORS preflight requests receive the baseline security headers and do not consume the application data-request quota; edge/WAF controls remain responsible for broader request abuse protection.
- Deployment documentation explains proxy trust boundaries and why platform/WAF controls are required for multi-instance hosting.

## Configuration

- `CINECOMPARE_RATE_LIMIT_MAX=120`
- `CINECOMPARE_RATE_LIMIT_WINDOW_MS=60000`
- `CINECOMPARE_TRUSTED_PROXY_IPS=` (optional comma-separated exact IP addresses)

Defaults are applied when values are absent or invalid. The limiter is process-local. By default, its key is the direct socket peer address and caller-supplied `X-Forwarded-For` is ignored. Forwarded addresses are used only when the direct peer exactly matches an IP in `CINECOMPARE_TRUSTED_PROXY_IPS`; the chain is walked from the trusted proxy inward so values spoofed farther left cannot override the client nearest the trusted proxy. CIDR ranges are not supported. If proxy addresses are dynamic, leave the allowlist empty and rely on a correctly configured hosting-edge/WAF per-client limiter rather than trusting arbitrary headers.

## Verified repository safeguards

- Demo mode remains the frontend default.
- The proxy remains read-only and returns 501 for unconfigured data endpoints.
- Demo and provider database scopes remain isolated.
- Database TLS is enforced for remote PostgreSQL hosts unless the connection string explicitly requests `sslmode=disable`; production must not use that override.
- Existing CI runs TypeScript checks, application tests, database schema/integration tests, provider sync tests, TMDB mocked tests, and a demo-mode production build.

## Request handling notes

- CORS `OPTIONS` preflights receive the same baseline security response headers as JSON responses and are excluded from the application data-request quota. Apply edge/WAF controls to preflight traffic if required.
- The local limiter is process-local and is not a distributed quota system. Multi-instance deployments must use platform/WAF rate limiting or a shared limiter before public launch.

## Required before production backend launch

These items require access to the actual hosting account/environment and cannot be truthfully completed from repository changes alone:

1. Confirm the hosting provider, service topology, deployment region, and exact production domain.
2. Configure a single exact `CINECOMPARE_ALLOWED_ORIGIN` for the frontend origin.
3. Configure server-only `DATABASE_URL` in the hosting secret manager; verify TLS certificate validation and least-privilege database access.
4. Run migrations as a controlled release step, not implicitly on every web process startup.
5. Configure automated encrypted backups and complete a restore drill.
6. Configure centralized logs, uptime/health alerts, error alerts, and database capacity monitoring.
7. Add hosting-platform/WAF rate limiting and verify rate-limit keys against real proxy topology. Configure `CINECOMPARE_TRUSTED_PROXY_IPS` only with stable, exact, directly connected proxy IPs; otherwise leave it empty and let the hosting edge enforce per-client limits.
8. Configure HTTPS, DNS, deployment protection, and rollback procedure.
9. Run load, concurrency, and failure-recovery tests against a staging environment.
10. Complete a security review before storing any partner credentials or enabling provider scope.

## Explicitly not enabled

No production deployment, DNS or hosting settings, production database mutation, secrets, paid service, provider integration, live showtimes, seat inventory, ticket prices, booking, or payment flow was changed or enabled.

## Exit criteria

The repository-side hardening is ready for review. Production readiness is not certified until all environment-dependent launch gates above are evidenced in the actual hosting platform and staging environment.
