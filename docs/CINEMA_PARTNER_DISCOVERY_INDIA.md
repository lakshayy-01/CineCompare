# Cinema Partner Discovery — India

Research snapshot: 23 December 2026

## Decision summary

**First discovery outreach: District / Orbgen Technologies Private Limited.** Its official developer page describes movie and showtime discovery with seat prices and remaining-seat information. Crucially, the same page says its connector is for personal use and directly invites teams building a product to contact District. This makes District the clearest first *conversation* for CineCompare, but it is **not** evidence of an available commercial API, a data licence, or permission to republish information.

**Second discovery outreach: BookMyShow / Big Tree Entertainment.** Its official contact page provides a general enquiry form, and its partner ecosystem indicates that partner workflows exist. The reviewed public material does not provide an open third-party showtime API contract. Ask to be routed to the team responsible for movie data partnerships or publisher integrations.

**Third discovery outreach: PVR INOX.** It is a relevant direct cinema-chain candidate. The reviewed corporate material provides an official website and corporate contact route, but no public third-party showtime API specification was found. Ask the official company channel to route the request to the technology/partnerships team.

No provider is connected, approved, or integrated. These are discovery leads only.

## 1. District / Orbgen Technologies — first discovery target

### Official evidence reviewed

- Official developer page: https://studio.district.in/mcp/
- The page describes movies and showtimes, including show times, seat prices and remaining-seat information.
- It explicitly labels the current connector as for personal use and tells teams building a product to contact District.
- The page lists developers@district.in as a feedback/contact address.
- The page describes an MCP endpoint for use with supported AI apps; this must **not** be assumed to be a licensed general-purpose partner API for CineCompare.

### Assessment

This is the strongest first outreach lead because District explicitly invites product builders to make contact. The public personal-use connector does not grant CineCompare permission to ingest, cache, compare, or republish District data. Ask whether a separate commercial partner API/feed exists and what approval is needed.

### Questions to ask

1. Does District offer an authorized commercial API or scheduled feed for an independent movie discovery/comparison product?
2. Can the partner feed return stable IDs for cities, cinema locations, movies, screens and individual showtimes?
3. Which fields are available: format, language, showtime, seat categories, base fare, convenience fees, taxes, total payable amount and availability?
4. What are the refresh cadence, source timestamps, expiry rules, rate limits and availability guarantees?
5. Are comparison display, caching, price history, attribution and outbound booking links permitted?
6. Is there a partner sandbox, sample dataset, API contract and named technical contact?
7. What commercial, privacy, security and legal review is required?

Official starting point: https://studio.district.in/mcp/  
Published developer contact on that page: developers@district.in

## 2. BookMyShow / Big Tree Entertainment — second discovery target

### Official evidence reviewed

- Official contact page: https://in.bookmyshow.com/contactus
- The page provides a general enquiry form and identifies Big Tree Entertainment Private Limited.
- The BookMyShow Partner app is described as restricted to registered partners. That indicates a partner ecosystem, but does not establish a public third-party movie-showtime API.
- Public data-sharing case studies do not prove that CineCompare can access live cinema-level showtimes, seat inventory, prices, or booking endpoints.

### Assessment

Use the official contact form to request routing to the movie data partnerships, publisher integrations, or technical partnerships team. Do not treat customer-support or partner-app access as authorization for CineCompare.

### Questions to ask

1. Does BookMyShow accept independent movie discovery/comparison platforms as authorized partners?
2. Is a read-only movie, cinema, showtime, price and availability feed available to approved partners?
3. What fields, cities, refresh cadence, attribution, caching and display rules are allowed?
4. Are booking deep links permitted, and what domains/tracking rules apply?
5. Is there a sandbox, sample payload, documented API contract, rate limit and technical onboarding process?
6. What commercial, legal, privacy and security review is required?

Official starting point: https://in.bookmyshow.com/contactus

## 3. PVR INOX — third discovery target

### Official evidence reviewed

- Official cinema website: https://www.pvrcinemas.com/
- Public corporate material lists a corporate communications contact, but that contact is not represented as a technical API contact.
- The reviewed material did not identify a public third-party showtime API specification or confirm an open developer programme.

### Assessment

Use the official company channel and ask to be routed to the technology partnerships or business development team. Do not infer API access from the consumer booking website or from internal cinema systems.

### Questions to ask

1. Does PVR INOX offer an authorized read-only showtime feed to comparison/discovery platforms?
2. Can a pilot be limited to one city or a small cinema group?
3. Are showtime, format, language, price breakdown, availability timestamp and official booking URL fields available?
4. Which team owns technical onboarding, data licensing, attribution and partner support?
5. What restrictions apply to caching, price display, refresh frequency and deep links?

Official starting point: https://www.pvrcinemas.com/

## 4. Partner evaluation checklist

Score a provider only after receiving written answers.

| Requirement | Must be confirmed |
|---|---|
| Authorization | Written permission for CineCompare's exact comparison and display use |
| Data scope | Movie, cinema, showtime, format, language, price and availability |
| Stable IDs | Provider IDs for city, cinema, movie and showtime |
| Feed mechanics | API contract, pagination, snapshots/deltas and cancellations |
| Freshness | Update cadence, source timestamp, expiry/TTL and outage semantics |
| Price semantics | Base fare, fees, taxes, final payable amount and currency |
| Booking | Approved handoff/deep-link contract and destination-domain allowlist |
| Operations | Sandbox, rate limits, support and incident process |
| Legal/privacy | Licence, attribution, caching and data-protection obligations |
| Commercials | Fees, revenue share, minimum commitments and settlement terms |

Reject any proposal that cannot explain data provenance, authorization, freshness and the right to display comparative information.

## 5. Recommended first pilot

- One authorized provider only.
- One city or limited set of cinemas.
- Read-only showtime feed first; no booking or payment permissions.
- Provider sandbox or approved sample fixtures before production credentials.
- Keep the provider disabled by default until written permission, credentials, technical tests, monitoring and rollback are approved.
- Display data source and last-updated time; distinguish stale/unavailable data from current listings.

## 6. What is not verified

- District's public MCP connector is not proof of a commercial CineCompare API licence.
- No partner has authorized CineCompare.
- No open public BookMyShow third-party movie-showtime API contract was identified in the reviewed material.
- No public PVR INOX third-party showtime API specification was identified in the reviewed material.
- No live data access, prices, seat inventory, booking, or commercial terms have been secured.

This document is discovery guidance only. It does not authorize scraping, reverse engineering, use of private endpoints, or display of third-party data.

## 7. Founder and agreement safeguards

Any formal commercial agreement, payment commitment, sharing of identity/legal documents, or acceptance of provider terms must be reviewed and handled with a parent/guardian or qualified adult adviser. Do not publish credentials or personal contact details in this repository.
