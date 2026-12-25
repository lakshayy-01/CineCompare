# CineCompare — Phase 6C: Backend Architecture & Cinema API Readiness

**Status:** Architecture proposal / preparation only  
**Product mode:** Demo  
**Live cinema integrations:** Not configured  
**Booking and payment:** Not implemented

This document defines a safe path from the current Vite demo to a provider-integrated product. It does not claim that any cinema partner has approved API access.

## 1. Phase 6C goals

- Keep the current demo experience working without a database or external cinema credentials.
- Define a backend boundary so the frontend never calls cinema providers directly.
- Normalize movies, cinemas, showtimes, price quotes, and booking states behind provider adapters.
- Prepare for provider onboarding without scraping websites or inventing live data.
- Specify concurrency, idempotency, timeout, and failure behavior before real booking is enabled.

## 2. Target architecture

```text
Web / Mobile clients
        |
        v
Backend API (versioned /api/v1)
        |
        +-- Location & Catalog service
        +-- Search / Comparison service
        +-- Pricing quote service
        +-- Booking orchestration (disabled until authorized)
        |
        +-- Provider adapter interface
        |       +-- Demo adapter (enabled)
        |       +-- Cinema partner adapters (unconfigured)
        |
        +-- PostgreSQL (durable records)
        +-- Redis (cache, rate limits, short-lived locks)
        +-- Queue / workers (provider calls, reconciliation)
        +-- Observability (logs, metrics, traces)
```

Start with a **modular monolith** rather than microservices. It is simpler for a small team and can be split later if traffic and operational needs justify it.

## 3. Suggested implementation stack

- Runtime: Node.js LTS + TypeScript.
- HTTP framework: Fastify (or the framework already selected by the project; avoid introducing a second server framework without need).
- Validation: Zod or JSON Schema at every API boundary.
- Database: PostgreSQL for users, provider mappings, quote records, and booking state.
- Cache / coordination: Redis, introduced only when a deployed backend needs it.
- Background jobs: a queue such as BullMQ when asynchronous provider work is required.
- Tests: unit tests for domain logic, contract tests for adapters, integration tests for API/database behavior.

These are recommendations, not installed dependencies. Do not add infrastructure packages until the repository and deployment target are reviewed.

## 4. Provider adapter contract

Every authorized provider integration must implement the same internal contract:

- `searchCinemas(location, dateRange)`
- `getShowtimes(cinemaId, movieId, date)`
- `getSeatAvailability(showtimeId)` — only if the provider officially exposes it.
- `createBookingHold(request, idempotencyKey)` — only if contractually supported.
- `confirmBooking(holdId, paymentReference)` — only after approved payment and provider flow exist.
- `getBookingStatus(providerBookingId)`

Return normalized data plus metadata: provider name, source timestamp, currency, timezone, and freshness/expiry. Never convert an unknown or stale response into confirmed availability.

The demo adapter must remain the default until credentials, documentation, commercial approval, and sandbox access are verified.

## 5. Initial API surface (design only)

| Endpoint | Purpose | Current state |
|---|---|---|
| `GET /api/v1/health` | Service health | Planned |
| `GET /api/v1/movies` | Movie catalog | Planned |
| `GET /api/v1/cinemas?city=` | Cinema discovery | Planned |
| `GET /api/v1/showtimes?movieId=&city=&date=` | Showtime comparison | Planned |
| `POST /api/v1/quotes` | Create short-lived price quote | Planned |
| `POST /api/v1/bookings/holds` | Request provider hold | Disabled |
| `POST /api/v1/bookings/:id/confirm` | Confirm provider booking | Disabled |
| `GET /api/v1/bookings/:id` | Read booking state | Planned |

Until real provider access exists, the current frontend adapter continues to supply clearly labeled demo data. A future backend should return an explicit `source: "demo"` or `source: "provider"` field and an `asOf` timestamp.

## 6. Booking consistency and duplicate prevention

When a provider booking flow is eventually authorized:

1. The client creates a unique idempotency key for one user booking attempt.
2. The backend stores the request and its state before contacting the provider.
3. The provider adapter forwards the key if the provider supports idempotency.
4. The backend uses a durable state machine: `created -> hold_pending -> held -> confirmation_pending -> confirmed`, with terminal `expired`, `failed`, or `cancelled` states.
5. Database uniqueness constraints prevent the same idempotency key from creating duplicate local booking attempts.
6. A short-lived Redis lock may reduce simultaneous work, but it is not the source of truth; database constraints and provider-side guarantees remain essential.
7. If a provider times out after receiving a request, mark the outcome `unknown/reconciliation_pending`; query provider status before retrying. Never blindly submit a second booking.
8. Reconcile pending states with a background worker and retain an audit trail.

**Important:** CineCompare cannot guarantee a seat or prevent all race conditions by itself. The cinema/provider's inventory and booking system is authoritative.

## 7. Security and reliability requirements

- Keep provider secrets only in server-side environment variables or a secrets manager. Never expose them through `VITE_*` variables.
- Validate and rate-limit public requests; apply per-user and per-IP limits.
- Use request IDs, structured logs, metrics, and redaction of personal/payment data.
- Set provider-specific connection and response timeouts; use bounded retries with exponential backoff only for safe/idempotent operations.
- Use circuit breakers and graceful degradation to demo/catalog-only mode when a provider is unavailable.
- Do not store raw card data. Use an approved payment provider if payments are introduced.
- Define retention, consent, privacy, and access-control policies before collecting personal data.

## 8. Data model to validate before migrations

- `movies`: internal movie identity and metadata.
- `cinemas`: internal cinema identity and location.
- `provider_mappings`: mapping between internal IDs and provider IDs.
- `showtime_snapshots`: provider/source timestamp and freshness window.
- `price_quotes`: itemized base price, fees, taxes, currency, expiry, source.
- `booking_attempts`: idempotency key, state, provider reference, timestamps.
- `booking_events`: append-only state transition / reconciliation history.

Do not create production migrations until provider requirements and the user/account model are known.

## 9. Delivery sequence

### 6C-A — Contract and boundary
- Review the existing frontend adapter and data types.
- Define shared normalized types and provider adapter interfaces.
- Keep demo adapter as the only active adapter.
- Add contract tests for demo adapter and explicit unconfigured-provider errors.

### 6C-B — Backend skeleton
- Select the server framework after inspecting the existing project setup.
- Add health endpoint, configuration validation, request validation, and error format.
- Add API client/service boundary to the frontend without changing demo behavior.

### 6C-C — Persistence and operations
- Add PostgreSQL only when hosting/environment is chosen.
- Add migrations, structured logs, metrics, rate limits, and integration tests.
- Add Redis/queue only for demonstrated cache or asynchronous workload needs.

### 6C-D — Partner sandbox onboarding
- Obtain official API documentation, written authorization, sandbox credentials, and rate limits from a cinema partner.
- Implement one adapter and provider contract tests.
- Keep booking disabled until hold, cancellation, payment, refund, and reconciliation semantics are verified.

## 10. Acceptance criteria

- Existing demo build and tests continue to pass.
- No frontend bundle contains provider secrets.
- No live availability or booking is shown unless returned by an authorized provider and timestamped.
- Unconfigured providers return a clear non-success response; they never fall back silently to fabricated live data.
- Duplicate booking attempts are protected by idempotency and durable state transitions before any live booking launch.
- Demo mode remains usable if backend/provider services are unavailable.

## 11. Immediate next action

Inspect the current repository structure and adapter implementation, then implement only the smallest 6C-A change that matches existing conventions. Do not add database, Redis, payments, or provider SDKs speculatively.
