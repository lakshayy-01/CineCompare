# CineCompare Backend Proxy Skeleton

This directory provides a **dependency-free Node.js HTTP proxy skeleton** matching the exact TypeScript contract in `src/services/cinemaAdapter.ts` and `src/services/httpAdapter.ts`.

## Why a Backend Proxy?
- Keeps future authorized cinema/ticketing API keys, signatures, and rate-limiting **strictly server-side** (never exposed in the Vite browser bundle).
- Normalizes third-party responses into CineCompare's domain types (`City`, `Movie`, `Cinema`, `ShowtimeOffer`, `CinemaShowtimeEntry`, `DealHighlight`).
- Enforces honest errors: until a licensed provider is wired in, every data endpoint returns `HTTP 501 Not Implemented` with `{ error: "PROVIDER_NOT_CONFIGURED" }`.

## Running Locally
```bash
node server/cinemaProxySkeleton.mjs
# Health check:
curl http://127.0.0.1:8787/api/health
```

## Contract Routes
| Method | Path | Adapter Method |
|---|---|---|
| GET | `/api/health` | Health & configuration status |
| GET | `/api/cities` | `getCities()` |
| GET | `/api/dates` | `getDates()` |
| GET | `/api/movies` | `getMovies()` |
| GET | `/api/movies/:slug` | `getMovieBySlug(slug)` |
| GET | `/api/cinemas` | `getCinemasByCity(...)` |
| GET | `/api/cinemas/:id` | `getCinemaById(id, origin)` |
| GET | `/api/cinemas/:id/showtimes` | `getShowtimesForCinema(...)` |
| GET | `/api/showtimes` | `getShowtimeOffers(...)` |
| GET | `/api/city-showtimes` | `getShowtimesByCity(...)` |
| GET | `/api/deals` | `getDealsByCity(cityId, locality)` |
| GET | `/api/search` | `search(q, cityId, options)` |

## Safety Rules
- Do **not** commit live API keys or `.env` files.
- Do **not** claim cinema partnerships, live seat availability, or real payment processing until authorized agreements and certified integrations are completed.
