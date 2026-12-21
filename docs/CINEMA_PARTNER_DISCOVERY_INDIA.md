# Cinema Partner Discovery — India

Research snapshot: 21 December 2026

## Decision summary

Start partner conversations with BookMyShow as the first discovery target, while keeping PVR INOX as a direct cinema-chain discovery target. This is a shortlist for permission-based discussions, not a claim that either organization has granted CineCompare API access.

Do not build a scraper or rely on undocumented/private endpoints. Do not ingest or republish listings, prices, seat availability, or booking links without written permission and a documented feed contract.

## 1. BookMyShow — first discovery target

### Public evidence

- BookMyShow's Partner app listing says access is restricted to registered BookMyShow partners and describes show/movie-level ticket sales and cinema performance reporting. This confirms a partner relationship program exists, but it does not document a public showtime API.
- A Databricks customer story published about BookMyShow says it shares data with publisher partners that list movies and events for lead generation and aggregation. It describes an API contract and configured filters using OpenSharing. This is evidence of a partner data-sharing workflow, not proof that an arbitrary startup can access live showtimes, seat availability, prices, or booking APIs.

### Discovery questions

1. Does BookMyShow accept independent movie discovery/comparison publishers as partners?
2. Is a read-only movie, cinema, showtime, and price feed available for approved partners?
3. What fields, cities, refresh cadence, attribution, caching, and display rules are allowed?
4. Are booking deep links permitted, and what are the approved domains and tracking rules?
5. Is there a sandbox, sample payload, API contract, rate limit, and technical onboarding process?
6. What commercial, legal, privacy, and security review is required?

### Publicly listed starting contact

The Google Play listing for BookMyShow Partner shows `techdesk@bookmyshow.com` as app support and states that the app is for registered partners. Treat this as a routing/support contact only; it is not confirmed as the API partnership or business-development team.

Reference:
- https://play.google.com/store/apps/details?id=com.bookmyshow.partner
- https://www.databricks.com/customers/bookmyshow/genie

## 2. PVR INOX — direct cinema-chain discovery target

### Public evidence

PVR INOX's public corporate materials identify its official website and corporate communications contact. The reviewed public material does not publish a third-party showtime API specification or confirm an open integration program.

### Discovery questions

1. Does PVR INOX offer an authorized read-only showtime feed to comparison/discovery platforms?
2. Can a pilot be limited to one city or a small cinema group?
3. Are showtime, format, language, price breakdown, availability timestamp, and official booking URL fields available?
4. Which team owns technical onboarding, data licensing, attribution, and partner support?
5. Are there restrictions on cache duration, price display, refresh frequency, and deep links?

### Public starting point

- Official website: https://www.pvrcinemas.com/
- Public corporate contact details in the reviewed company release: https://nsearchives.nseindia.com/corporate/PVRINOXLTD_10122026132144_PVRINOXOpeningofscreens10122026.pdf

The corporate communications contact is not represented here as a technical API contact. Ask the official company channel to route the inquiry to the appropriate partnerships/technology team.

## 3. Partner evaluation checklist

Score each candidate only after receiving written answers:

| Requirement | Must be confirmed |
|---|---|
| Authorization | Written permission for comparison and display use |
| Data scope | Movie, cinema, showtime, format, language, price, availability |
| Stable IDs | Provider IDs for cinema, movie, showtime |
| Feed mechanics | API contract, pagination, snapshot/delta, cancellations |
| Freshness | Update cadence, source timestamp, expiry/TTL |
| Price semantics | Base fare, fee, tax, final payable amount, currency |
| Booking | Approved deep-link/booking flow and domain allowlist |
| Operations | Sandbox, rate limits, support, outage process |
| Legal/privacy | License, attribution, caching, data protection obligations |
| Commercials | Fees, revenue share, minimum commitments, settlement terms |

Reject any proposal that cannot explain data provenance, authorization, refresh guarantees, and the right to display the data.

## 4. Recommended first pilot

- One authorized provider only.
- One city or limited set of cinemas.
- Read-only showtime feed first; no booking or payment permissions.
- Provider sandbox or sample fixtures before production credentials.
- Keep provider disabled by default until written permission, credentials, technical tests, monitoring, and rollback are approved.
- Display source and last-updated time; clearly distinguish stale/unavailable data from current listings.

## 5. What is not verified

- No open public BookMyShow movie-showtime API was identified in the reviewed sources.
- No public PVR INOX third-party showtime API specification was identified in the reviewed sources.
- No partner has authorized CineCompare.
- No live data access, pricing, inventory, booking, or commercial terms have been secured.

This document is discovery guidance only. It does not authorize scraping, reverse engineering, use of private endpoints, or display of third-party data.
