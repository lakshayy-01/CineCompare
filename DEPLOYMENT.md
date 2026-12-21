# CineCompare — Demo Deployment Guide

CineCompare is currently configured in **illustrative demo mode only** (`VITE_DATA_ADAPTER_MODE=demo`). No database, live cinema APIs, partner credentials, or real booking/payment flows are configured.

## Included Deployment Configuration
- `.gitignore` — prevents committing `node_modules/`, `dist/`, `.env*` secrets (while keeping `.env.example`), and local build artifacts.
- `.github/workflows/ci.yml` — GitHub Actions workflow running `npm ci`, TypeScript check, `npm test`, and `npm run build` on pushes and pull requests to `main`/`master`.
- `vercel.json` — Vercel static SPA configuration with rewrite fallback to `/index.html`, security headers, and `VITE_DATA_ADAPTER_MODE=demo`.
- `netlify.toml` — Netlify build, SPA redirect, security headers, and `VITE_DATA_ADAPTER_MODE=demo`.
- `public/_redirects` & `public/_headers` — copied into `dist/` automatically for Cloudflare Pages / Netlify static hosting.

> `Permissions-Policy` allows `geolocation=(self)` so the opt-in **"Use my current location"** feature works over HTTPS in production, while denying camera and microphone access.

## Pre-Deployment Checklist
1. Initialize Git (if not already done) and verify no `.env` files or secrets exist:
   ```bash
   cd /Users/lakshayy../.gemini/antigravity/scratch/cinecompare
   git init
   git status
   ```
2. Run local checks:
   ```bash
   npm ci
   ./node_modules/.bin/tsc --noEmit -p tsconfig.json
   npm test
   VITE_DATA_ADAPTER_MODE=demo npm run build
   ```
3. Push to a new GitHub repository so `.github/workflows/ci.yml` runs automatically.

## Option A — Vercel (Free Tier, Automatic HTTPS)
1. Sign in at vercel.com and click **Add New → Project**.
2. Import your GitHub repository.
3. Confirm settings (auto-detected from `vercel.json`):
   - Framework Preset: `Vite`
   - Build Command: `npm run build`
   - Output Directory: `dist`
   - Environment Variable: `VITE_DATA_ADAPTER_MODE=demo`
4. Click **Deploy**. Verify `/`, `/movies`, `/cinemas`, `/compare`, `/saved`, and `/deals` all survive a hard refresh.

## Option B — Netlify (Free Tier, Automatic HTTPS)
1. Sign in at netlify.com and click **Add new site → Import an existing project**.
2. Select your GitHub repository.
3. Settings are auto-loaded from `netlify.toml` (`npm run build`, publish `dist`, `VITE_DATA_ADAPTER_MODE=demo`).
4. Click **Deploy site**.

## Option C — Cloudflare Pages (Free Tier, Automatic HTTPS)
1. In Cloudflare Dashboard → **Workers & Pages → Create → Pages → Connect to Git**.
2. Set Build Command to `npm run build`, Build Output Directory to `dist`, and Environment Variable `VITE_DATA_ADAPTER_MODE=demo`.
3. `public/_redirects` and `public/_headers` handle SPA fallback and security headers automatically.

## Important Rules
- Do **not** add real cinema API keys or secrets to any `VITE_*` variable (they are embedded in public browser bundles).
- Keep the illustrative **DEMO DATA** disclaimers visible until authorized cinema APIs are integrated server-side.


## Backend production hardening status (Phase 6D.7A)

The read-only proxy includes conservative defaults for API request rate limiting (120 requests per direct peer per 60 seconds), URL length limits, and baseline security response headers. Tune limits only after observing legitimate traffic and the hosting platform's network topology. The proxy deliberately does not trust `X-Forwarded-For`; if deployed behind a reverse proxy, configure platform-level rate limiting as an additional control and validate the actual socket peer behavior.

Before a production backend launch, separately configure a single exact `CINECOMPARE_ALLOWED_ORIGIN`, server-only database credentials, TLS, database backups/restore drills, monitoring/alerting, and provider authorization. The current CI validates code and PostgreSQL integration in a test container; it does not prove that a production host, DNS, secrets, backups, or monitoring are configured.
