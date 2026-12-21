# Phase 6D.3 — TMDB metadata provider foundation

## Scope
This phase adds a server-only TMDB client, metadata normalizer, and isolated database storage. It does not create canonical cinema listings, showtimes, prices, availability, bookings, or payment records.

## Safety and activation
- Demo mode remains the application default.
- The TMDB client is disabled unless `TMDB_METADATA_SYNC_ENABLED=true`.
- Requests require the server-side `TMDB_READ_ACCESS_TOKEN` environment variable.
- Never put the token in a `VITE_*` variable or browser code.
- Automated tests use mocked fetch responses and make no external TMDB requests.
- No API credentials are included in this repository.

## Stored metadata
Migration 004 creates `provider_movie_metadata`, separate from canonical `movies`. Optional overview, release date, language, genres, poster path, and backdrop path are retained only when valid. Runtime, Indian certification, cinema availability, and release/showing status are not inferred from TMDB metadata.

## Verification
Run:
```bash
node tests/tmdb-provider-check.mjs
```

## Licensing and attribution
Before enabling requests in a commercial product, confirm TMDB's current commercial-use terms and obtain any required permission. The app must display TMDB attribution as required by the applicable terms. This foundation stores the provider attribution text and URL alongside each metadata record; it does not imply TMDB endorsement.

## Not included
No live API sync job, frontend integration, canonical movie matching, showtime provider, cinema partner integration, booking, payment, or deployment changes.
