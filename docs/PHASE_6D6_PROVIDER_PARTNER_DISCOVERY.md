# Phase 6D.6 — India Cinema / Ticketing Provider Partner Discovery

**Status:** Research only. No provider is connected, approved, or integrated.

## Executive decision

Do not build a production adapter against undocumented or reverse-engineered consumer endpoints. The next real-data milestone depends on written permission and a documented partner feed/API contract.

**Best first discovery lead: District (Orbgen Technologies Private Limited).** Its official developer page describes movie discovery, showtimes, seat prices, availability and booking capabilities, and explicitly invites product builders to contact its developer team. This is a lead for a partnership conversation, not evidence that a third-party production API is already available.

**Second discovery lead: BookMyShow (Big Tree Entertainment).** Public information confirms partner-only tooling and partner data-sharing/integration workflows, but does not establish a public self-serve cinema-showtime API for CineCompare.

**Cinema-chain lead: PVR INOX.** It is a major cinema operator, but this research did not verify a public developer API or partner feed specification. Approach through an official corporate/business contact route and request the correct technical partnerships contact.

## Evidence reviewed

### 1. District

- Official developer page: https://studio.district.in/mcp/
- The page describes a District MCP interface with movie/show discovery, seat prices and availability.
- It explicitly distinguishes personal-use connection from product builders: teams building a product are asked to contact District.
- Published developer contact on the page: developers@district.in.
- Official movie booking terms identify Orbgen Technologies Private Limited as the entity facilitating movie ticket sales on District: https://www.district.in/policies/movies/booking-terms/

**Assessment:** Highest-priority discovery lead because the official page expressly invites product integration discussions. The public MCP interface is not proof of a general commercial API license or permission to ingest/re-publish data in CineCompare. Ask whether a partner API/feed exists, commercial terms, permitted use, rate limits, freshness guarantees, attribution, and booking handoff rules.

### 2. BookMyShow

- Official contact page: https://in.bookmyshow.com/contactus
- Official partner app listing says access is restricted to registered BookMyShow partners: https://play.google.com/store/apps/details?id=com.bookmyshow.partner
- Databricks' customer case study describes BookMyShow standardizing publisher-partner data sharing through OpenSharing and API contracts: https://www.databricks.com/customers/bookmyshow/genie

**Assessment:** A partner ecosystem and data-sharing capability exist, but the sources above do not document an open public movie-showtime API or guarantee that the publisher workflow includes cinema-level live showtimes, seat inventory, or prices. Contact BookMyShow through its official contact/partner route and request the relevant business-development/technical integration team.

### 3. PVR INOX

- Official cinema site: https://www.pvrcinemas.com/
- Corporate website and official contact details should be used to request the correct technology/partnership contact.
- This research did not find a public developer portal or published third-party showtime API contract.

**Assessment:** Important direct cinema-chain candidate, but API access, fields, permissions, and commercial terms remain unverified. Do not infer API availability from the existence of its consumer booking website or internal systems.

## Provider comparison

| Candidate | Official evidence found | Public third-party API verified? | Recommended action |
|---|---|---:|---|
| District / OTPL | Product-builder invitation; movie/show/seat-price capabilities described | No | First partnership inquiry |
| BookMyShow | Registered-partner tooling; publisher data-sharing workflow | No | Ask about publisher/aggregator integration |
| PVR INOX | Official cinema operator website | No | Request technical partnerships contact |

## Questions to ask every provider

1. Do you offer a licensed API or scheduled feed for an independent movie discovery/comparison product?
2. Can it provide stable IDs for cities, cinema locations, screens, movies, and individual shows?
3. Are showtimes, formats, seat categories, ticket prices, convenience fees, taxes, and availability included?
4. How frequently is each field refreshed, and what freshness/uptime SLA is offered?
5. Are full snapshots, incremental updates, cancellations, and reschedules documented?
6. May CineCompare display and compare the supplied prices/availability against other authorized providers?
7. Is outbound booking handoff permitted? If so, what URL/deep-link or booking contract is supported?
8. What are the commercial terms, attribution requirements, privacy/security obligations, rate limits, and production approval process?
9. Is there a sandbox and a test dataset that does not represent real inventory?

## Integration acceptance gate

Do not enable a provider in production until all of the following are recorded:

- Written authorization covering CineCompare's exact use case.
- Official API/feed documentation and a named provider technical contact.
- Sandbox credentials supplied through a secure secret-management process (never committed to Git).
- Stable provider IDs and documented mapping rules.
- Documented snapshot/delta semantics, deletion/cancellation behavior, timezone, currency, and fee/tax semantics.
- Freshness expectations and outage/stale-data behavior.
- Permission to display comparative pricing and availability.
- Booking handoff permissions and approved destination domains, if applicable.
- Legal/privacy review and production sign-off.

## Engineering decision

Keep the current provider adapter framework and demo mode unchanged. Build no scraper, undocumented endpoint client, or fake live feed. Once a provider grants access, implement one isolated adapter behind the existing adapter boundary, with mocked contract tests first and sandbox integration tests second.

TMDB remains movie metadata only; it is not a cinema-showtime or seat-inventory source.

## Next milestone

**Phase 6D.7A — Backend Production Readiness** can proceed without a provider: harden the proxy, verify database operations, add operational checks, and document deployment gates while keeping demo mode enabled. **Phase 6D.7B — First Authorized Provider Adapter** begins only after one provider supplies written authorization and a usable contract. Until then, continue with provider-neutral contract tests and demo-mode QA; do not label any data as live.

## Minor-founder safety note

Any formal commercial agreement, payment commitment, or sharing of legal/business documents should be reviewed and handled with a parent/guardian or qualified adult adviser. Do not publish credentials or personal contact details in this repository.
