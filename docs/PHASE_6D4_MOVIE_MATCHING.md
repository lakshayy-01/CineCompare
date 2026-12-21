# Phase 6D.4 — Human-reviewed movie identity matching

## Goal
Provide a safe bridge between third-party movie metadata and CineCompare's provider-sourced canonical movie records without guessing that two similarly named films are the same movie.

## What this phase adds
- A separate review table keyed to the provider metadata record.
- A review queue for metadata that has not yet been approved or rejected.
- An explicit approval operation that requires an existing provider-sourced canonical movie ID.
- A rejection operation and the ability to reconsider a rejected item later.
- Transactional writes and database constraints that prevent approved matches from pointing to demo movies.

## Matching policy
- No fuzzy title matching, automatic linking, or silent canonical movie updates.
- Similar titles, translations, remakes, and films released in different years must be reviewed deliberately.
- TMDB metadata remains separate from canonical movie data until a human explicitly approves a mapping.
- This phase does not import TMDB records into canonical movies, change movie pages, or create cinema showtimes.

This change is stacked on Phase 6D.3 so the same CI workflow verifies the complete provider foundation before it can be merged.

## Run checks
```bash
node tests/tmdb-movie-matching-check.mjs
```

## Not included
No cinema/provider showtime feed, cinema identity matching, live availability, prices, booking, payment, admin UI, authentication, TMDB activation, or deployment.
