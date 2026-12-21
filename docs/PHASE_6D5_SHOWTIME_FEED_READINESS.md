# Phase 6D.5 — Authorized cinema showtime-feed readiness

## Goal

Prepare CineCompare to ingest real cinema showtimes only from a cinema chain, ticketing platform, or data provider that has explicitly authorized the intended use. This phase is an integration contract and rollout plan, not a live data integration.

## Current verified foundation

- The provider sync runner already supports paginated snapshots, cancellation, rate limiting, bounded retries, advisory locks, sync-run records, and provider-scoped showtime upserts.
- The showtime normalizer preserves raw format labels, validates timestamps and HTTPS booking URLs, and keeps missing fee/tax values NULL rather than inventing a final price.
- The database separates `demo` and `provider` rows and stores provider external IDs for cities, movies, cinemas, and showtimes.
- Provider showtime writes require matching provider-sourced city, movie, and cinema records. A movie metadata record from TMDB alone is not a showtime-ready canonical movie.
- Phase 6D.4 adds a human-reviewed movie identity review path. It does not match cinema identities or authorize a provider feed.

## Required partner inputs before implementation

For each proposed provider, obtain and document:

1. Written permission covering ingestion, caching, display, refresh frequency, geography, and commercial comparison use.
2. API/feed documentation and a named technical contact.
3. Stable external IDs for cinemas, movies, and showtimes (or a documented alternative).
4. Feed semantics: full snapshot vs delta, pagination/cursors, deletion/cancellation signals, and the exact scope of a snapshot.
5. Timezone and timestamp guarantees. Store instants as timestamps; derive display dates/times in Asia/Kolkata only when that is the provider's documented timezone.
6. Pricing semantics: base ticket price, convenience fee, tax, currency, and whether the supplied final amount is authoritative.
7. Availability semantics and refresh/expiry guarantees.
8. Official booking/deep-link rules, allowed destination domains, attribution, API limits, and incident/support process.

No provider should be selected or represented as integrated until these items are verified.

## Ingestion contract

An authorized adapter must implement the existing connector contract and return normalized snapshot pages:

- Provider identity is stable and configured server-side.
- Each record carries a stable provider showtime ID plus provider-scoped city, movie, and cinema identifiers.
- A record is accepted only after its city, movie, and cinema identifiers resolve to provider-sourced canonical entities. Unresolved identities go to a review/reconciliation queue; they must not be guessed from names or silently attached to demo entities.
- `isFullSnapshot` may be true only when the provider confirms that all pages for the declared scope were fetched successfully. A partial page, failed page, or incomplete cursor must never deactivate unseen showtimes.
- Delta feeds must explicitly communicate upserts and removals; they must not be treated as full snapshots.
- Repeated delivery must be idempotent. Stable external IDs and the existing provider-scoped keys are required.
- Missing fee/tax/final price remains unknown. Never derive convenience fees, taxes, or a final payable amount from another provider, TMDB, demo pricing, or assumptions.
- Availability is time-sensitive. Preserve source timestamps and use provider-specific TTL/expiry policy; stale data must not be presented as live.
- Booking URLs must be HTTPS and additionally checked against the partner's documented allowed domains before display.

## Identity reconciliation

1. Cities: map the provider's city identifier to a verified city record; do not infer city from cinema name.
2. Cinemas: require a verified provider cinema ID and review ambiguous branches/addresses. A chain brand is not a unique cinema identity.
3. Movies: use provider movie IDs where supplied. TMDB metadata is descriptive metadata only; title similarity, language, year, remake status, and translations are not enough to auto-link.
4. Showtimes: key by provider showtime ID and retain the provider's original identifier. A changed time may be an update only when the partner's identity rules say it is the same showtime.

## Failure and freshness rules

- Retry only transient errors (rate limits, timeouts, server errors) with bounded backoff and respect partner limits.
- Treat authentication, permission, schema, and validation errors as non-retryable until corrected.
- Never mark a provider feed successful if any required page is missing.
- Do not deactivate records after an incomplete or failed sync.
- Keep provider health, last successful sync, record counts, and sanitized errors visible to operators.
- On expiry or provider outage, show a clear unavailable/stale state rather than silently falling back to demo data as if it were real.

## Security and rollout

- Credentials remain server-side in a secret manager/environment; never use `VITE_*` variables or commit credentials.
- Use least-privilege, read-only credentials where possible; do not request booking/payment permissions for a showtime-read integration.
- Start with a provider sandbox or a small, explicitly authorized city scope.
- Run contract fixtures and PostgreSQL integration tests before enabling a provider.
- Keep the provider disabled by default until legal/commercial approval, credentials, attribution, monitoring, and rollback are verified.
- Roll back by disabling the provider and preventing new syncs; preserve audit history and do not rewrite demo records.

## Explicitly not included

No provider is connected in this phase. No real cinema names, live showtimes, seat availability, prices, booking links, credentials, API calls, booking/payment flow, admin UI, or production deployment are added. TMDB does not supply cinema showtimes and is not a substitute for an authorized cinema feed.

## Exit criteria for a future live integration phase

A named provider, written authorization, complete feed documentation, stable identity mapping, domain allowlist, successful sandbox contract tests, idempotent PostgreSQL integration tests, freshness monitoring, and an approved limited rollout plan must all exist before live data is enabled.
