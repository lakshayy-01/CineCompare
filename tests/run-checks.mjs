import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function assert(condition, message, errors) {
  if (!condition) errors.push(message);
}

function callProxy(proxy, method, urlPath, headers = {}) {
  return new Promise((resolve) => {
    const req = { method, url: urlPath, headers, socket: { remoteAddress: headers['x-test-ip'] || '127.0.0.1' } };
    let statusCode = 200;
    let resHeaders = {};
    let body = '';
    const res = {
      writeHead(code, hdrs) {
        statusCode = code;
        resHeaders = hdrs || {};
      },
      end(chunk) {
        if (chunk) body += chunk;
        resolve({ statusCode, headers: resHeaders, body });
      },
    };
    proxy.emit('request', req, res);
  });
}

async function main() {
  const vite = await createServer({
    root: projectRoot,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  const errors = [];
  const results = [];
  const pass = (label, detail = '') => results.push({ label, detail });

  try {
    const { demoAdapter } = await vite.ssrLoadModule('/src/services/demoAdapter.ts');
    const { isAbortError } = await vite.ssrLoadModule('/src/services/cinemaAdapter.ts');
    const { createMockHarnessAdapter, MockApiError } = await vite.ssrLoadModule('/src/services/mockHarness.ts');
    const { createHttpCinemaAdapter, HttpAdapterError } = await vite.ssrLoadModule('/src/services/httpAdapter.ts');
    const { DEMO_CITIES, DEMO_CINEMAS } = await vite.ssrLoadModule('/src/data/demoLocations.ts');
    const { DEMO_MOVIES } = await vite.ssrLoadModule('/src/data/demoMovies.ts');
    const dd = await vite.ssrLoadModule('/src/data/demoData.ts');
    const cd = await vite.ssrLoadModule('/src/utils/cinemaDiscovery.ts');
    const md = await vite.ssrLoadModule('/src/utils/movieDiscovery.ts');
    const pricing = await vite.ssrLoadModule('/src/utils/pricing.ts');
    const share = await vite.ssrLoadModule('/src/utils/compareShare.ts');
    const watchlist = await vite.ssrLoadModule('/src/utils/watchlist.ts');
    const calc = await vite.ssrLoadModule('/src/utils/groupFeeCalculator.ts');
    const dist = await vite.ssrLoadModule('/src/utils/distance.ts');
    const dates = await vite.ssrLoadModule('/src/utils/dates.ts');
    const todayKey = dates.getTodayIstDateKey();

    // --- PHASE 1: Location & Distance ---
    assert(DEMO_CITIES.length === 10, `Expected 10 demo cities, got ${DEMO_CITIES.length}`, errors);
    const mumCenter = await demoAdapter.getCinemasByCity({ cityId: 'mumbai' });
    const mumBandra = await demoAdapter.getCinemasByCity({ cityId: 'mumbai', locality: 'Bandra West' });
    assert(mumBandra[0]?.area === 'Bandra West', 'Bandra West venue should sort first', errors);
    assert(
      mumBandra[0].distanceKm < mumCenter.find((c) => c.area === 'Bandra West').distanceKm,
      'Locality distance should be shorter than city center distance',
      errors
    );
    assert(
      Number.isFinite(dist.haversineDistanceKm(DEMO_CITIES[0].coordinates, DEMO_CINEMAS[0].coordinates)),
      'Haversine distance should be finite',
      errors
    );
    pass('Phase 1 Location', '10 cities, Bandra distance update verified');

    // --- PHASE 2: Movie Discovery ---
    assert(DEMO_MOVIES.length === 12, `Expected 12 demo movies, got ${DEMO_MOVIES.length}`, errors);
    assert(md.getComingSoonMovies(DEMO_MOVIES).length === 3, 'Expected 3 coming soon movies', errors);
    assert(md.getFeaturedMovies(DEMO_MOVIES).length === 4, 'Expected 4 featured movies', errors);
    const langCounts = md.countMoviesByLanguage(DEMO_MOVIES);
    for (const lang of md.MOVIE_LANGUAGES) {
      assert(langCounts[lang] > 0, `Missing language coverage: ${lang}`, errors);
    }
    const genreCounts = md.countMoviesByGenre(DEMO_MOVIES);
    for (const genre of md.MOVIE_GENRES) {
      assert(genreCounts[genre] > 0, `Missing genre coverage: ${genre}`, errors);
    }
    const rSorted = md.filterAndSortMovies(DEMO_MOVIES, {
      ...md.DEFAULT_MOVIE_FILTERS,
      sortBy: 'rating_desc',
    });
    const firstNull = rSorted.findIndex((m) => m.rating === null);
    const lastRated = rSorted.reduce((acc, m, idx) => (m.rating !== null ? idx : acc), -1);
    assert(firstNull === -1 || firstNull > lastRated, 'Null ratings must sort last', errors);
    pass('Phase 2 Movies', '12 films, 8 langs, 8 genres, null-rating sort');

    // --- PHASE 3 + QA BUGS #1–#5 ---
    // Bug #1: Secondary movie languages in every city
    const delCinemas = await demoAdapter.getCinemasByCity({ cityId: 'delhi' });
    const delMap = await demoAdapter.getShowtimesByCity({ cityId: 'delhi', dateKey: todayKey });
    const delKannada = cd.buildCinemaDiscoveryItems({
      cinemas: delCinemas,
      cityName: 'Delhi',
      cityId: 'delhi',
      movies: DEMO_MOVIES,
      showtimesByCinema: delMap,
      filters: { ...cd.createDefaultCinemaFilters(todayKey), language: 'Kannada' },
    });
    assert(delKannada.length > 0, 'Bug #1: Delhi + Kannada returned 0', errors);
    for (const city of DEMO_CITIES) {
      const cMap = await demoAdapter.getShowtimesByCity({ cityId: city.id, dateKey: todayKey });
      const actualLangs = new Set(Object.values(cMap).flat().map((e) => e.language));
      const expectedLangs = new Set(
        md.getNowShowingInCity(DEMO_MOVIES, city.id).flatMap((m) => m.languages)
      );
      for (const l of expectedLangs) {
        assert(actualLangs.has(l), `Bug #1: ${city.name} missing language ${l}`, errors);
      }
    }
    pass('QA Bug #1', `Delhi+Kannada=${delKannada.length} venues; 10/10 cities full coverage`);

    // Bug #2: Dynamic Cinema.startingTotalInr across all 42 cinemas & pricing sum
    let totalRows = 0;
    for (const city of DEMO_CITIES) {
      const resolved = await demoAdapter.getCinemasByCity({ cityId: city.id });
      const showMap = await demoAdapter.getShowtimesByCity({ cityId: city.id, dateKey: todayKey });
      for (const c of resolved) {
        const entries = showMap[c.id] ?? [];
        for (const e of entries) {
          totalRows++;
          assert(
            e.slot.basePriceInr + e.slot.convenienceFeeInr + e.slot.taxesInr ===
              e.slot.finalPayableInr,
            `Pricing sum mismatch on ${e.key}`,
            errors
          );
        }
        if (entries.length > 0) {
          const minActual = Math.min(...entries.map((e) => e.slot.finalPayableInr));
          assert(
            c.startingTotalInr === minActual,
            `Bug #2: ${c.name} startingTotalInr=${c.startingTotalInr} !== ${minActual}`,
            errors
          );
        }
      }
    }
    pass('QA Bug #2', `42/42 cinemas dynamic startingTotalInr; ${totalRows} rows verified`);

    // Bug #3: HowItWorksSection uses calculateDemoPricing (18% tax)
    const optA = pricing.calculateDemoPricing(240, 56);
    const optB = pricing.calculateDemoPricing(250, 24);
    assert(optA.finalPayableInr === 306 && optB.finalPayableInr === 278, 'Bug #3 math mismatch', errors);
    const hiwSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/home/HowItWorksSection.tsx'),
      'utf8'
    );
    assert(
      hiwSrc.includes('calculateDemoPricing(240, 56)') &&
        hiwSrc.includes('calculateDemoPricing(250, 24)') &&
        !hiwSrc.includes('Save ₹22'),
      'Bug #3: HowItWorksSection missing calculateDemoPricing or has stale ₹22',
      errors
    );
    pass('QA Bug #3', `HowItWorks ₹${optA.finalPayableInr} vs ₹${optB.finalPayableInr}, save ₹${optA.finalPayableInr - optB.finalPayableInr}`);

    // Bug #4: MovieCard lowest demo totals match independent offer scan
    for (const movie of DEMO_MOVIES.filter((m) => m.releaseStatus === 'now_showing')) {
      const lowest = dd.getMovieLowestDemoTotal(movie, 'mumbai');
      let trueMin = Infinity;
      for (const lang of movie.languages) {
        const offers = await demoAdapter.getShowtimeOffers({
          movieId: movie.id,
          cityId: 'mumbai',
          dateKey: todayKey,
          language: lang,
        });
        for (const o of offers) {
          for (const s of o.showtimes) {
            if (s.finalPayableInr < trueMin) trueMin = s.finalPayableInr;
          }
        }
      }
      assert(lowest && lowest.lowestFinalInr === trueMin, `Bug #4 mismatch for ${movie.title}`, errors);
    }
    assert(
      dd.getMovieLowestDemoTotal(
        DEMO_MOVIES.find((m) => m.releaseStatus === 'coming_soon'),
        'mumbai'
      ) === null,
      'Bug #4: Coming soon should return null total',
      errors
    );
    pass('QA Bug #4', '9/9 Now Showing exact lowest demo total; Coming Soon=null');

    // Bug #5: CompareContext toast timer race guard
    const ccSrc = fs.readFileSync(
      path.join(projectRoot, 'src/context/CompareContext.tsx'),
      'utf8'
    );
    assert(
      ccSrc.includes('toastTimerRef = useRef<number | null>(null)') &&
        ccSrc.includes('clearToastTimer();') &&
        ccSrc.includes('useEffect(() => clearToastTimer, [clearToastTimer]);'),
      'Bug #5: CompareContext timer cleanup guard missing',
      errors
    );
    pass('QA Bug #5', 'Toast timer ref + clear + unmount cleanup confirmed');

    // --- PHASE 4: Mock Harness + HttpAdapter + Proxy Skeleton ---
    const harness = createMockHarnessAdapter(demoAdapter, { latencyMs: 30, errorRate: 0 });
    const t0 = Date.now();
    await harness.getMovies();
    assert(Date.now() - t0 >= 25, 'Mock harness latencyMs failed', errors);

    harness.updateHarnessConfig({ latencyMs: 0, failNextCount: 1 });
    let failOnce = false;
    try {
      await harness.getCities();
    } catch (e) {
      failOnce = e instanceof MockApiError && e.code === 'SIMULATED_FAILURE';
    }
    assert(failOnce, 'failNextCount did not throw', errors);
    assert((await harness.getCities()).length === 10, 'Retry after failNextCount failed', errors);

    harness.updateHarnessConfig({ errorRate: -1 });
    assert(harness.getHarnessConfig().errorRate === 0, 'Negative errorRate clamp failed', errors);
    harness.updateHarnessConfig({ errorRate: 2 });
    assert(harness.getHarnessConfig().errorRate === 1, 'Upper errorRate clamp failed', errors);

    const proxy = createProxyServer();
    const health = await callProxy(proxy, 'GET', '/api/health');
    const opt = await callProxy(proxy, 'OPTIONS', '/api/movies');
    const post = await callProxy(proxy, 'POST', '/api/movies');
    const nf = await callProxy(proxy, 'GET', '/api/missing');
    assert(
      health.statusCode === 200 &&
        opt.statusCode === 204 &&
        post.statusCode === 405 &&
        nf.statusCode === 404,
      'Proxy status check failed',
      errors
    );
    assert(
      health.headers['X-Content-Type-Options'] === 'nosniff' &&
        health.headers['X-Frame-Options'] === 'DENY' &&
        health.headers['Referrer-Policy'] === 'no-referrer' &&
        health.headers['Cache-Control'] === 'no-store',
      'Proxy security response headers missing',
      errors
    );
    assert(
      opt.headers['X-Content-Type-Options'] === 'nosniff' &&
        opt.headers['X-Frame-Options'] === 'DENY' &&
        opt.headers['Referrer-Policy'] === 'no-referrer' &&
        opt.headers['Cache-Control'] === 'no-store' &&
        opt.headers['Vary'] === 'Origin',
      'Proxy preflight security headers missing',
      errors
    );
    const limitedProxy = createProxyServer({ rateLimitMax: 2, rateLimitWindowMs: 60_000 });
    await callProxy(limitedProxy, 'GET', '/api/health', { 'x-test-ip': '198.51.100.10' });
    await callProxy(limitedProxy, 'GET', '/api/health', { 'x-test-ip': '198.51.100.10' });
    const limited = await callProxy(limitedProxy, 'GET', '/api/health', { 'x-test-ip': '198.51.100.10' });
    const separatePeer = await callProxy(limitedProxy, 'GET', '/api/health', { 'x-test-ip': '198.51.100.11' });
    assert(
      limited.statusCode === 429 &&
        limited.headers['Retry-After'] &&
        separatePeer.statusCode === 200,
      'Proxy per-peer rate limit check failed',
      errors
    );
    const preflightLimitedProxy = createProxyServer({
      rateLimitMax: 1,
      rateLimitWindowMs: 60_000,
    });
    const preflight = await callProxy(preflightLimitedProxy, 'OPTIONS', '/api/movies', {
      'x-test-ip': '198.51.100.30',
    });
    const firstGetAfterPreflight = await callProxy(
      preflightLimitedProxy,
      'GET',
      '/api/health',
      { 'x-test-ip': '198.51.100.30' }
    );
    const secondGetAfterPreflight = await callProxy(
      preflightLimitedProxy,
      'GET',
      '/api/health',
      { 'x-test-ip': '198.51.100.30' }
    );
    assert(
      preflight.statusCode === 204 &&
        firstGetAfterPreflight.statusCode === 200 &&
        secondGetAfterPreflight.statusCode === 429,
      'Proxy OPTIONS preflight should include security headers and not consume the application quota',
      errors
    );

    const trustedProxy = createProxyServer({
      rateLimitMax: 2,
      rateLimitWindowMs: 60_000,
      trustedProxyIps: ['203.0.113.10'],
    });
    const proxyHeadersFor = (clientIp) => ({
      'x-test-ip': '203.0.113.10',
      // A spoofed left-most value must not override the true client nearest the trusted proxy.
      'x-forwarded-for': `192.0.2.99, ${clientIp}`,
    });
    await callProxy(trustedProxy, 'GET', '/api/health', proxyHeadersFor('198.51.100.20'));
    await callProxy(trustedProxy, 'GET', '/api/health', proxyHeadersFor('198.51.100.20'));
    const limitedForwardedClient = await callProxy(
      trustedProxy,
      'GET',
      '/api/health',
      proxyHeadersFor('198.51.100.20')
    );
    const separateForwardedClient = await callProxy(
      trustedProxy,
      'GET',
      '/api/health',
      proxyHeadersFor('198.51.100.21')
    );
    assert(
      limitedForwardedClient.statusCode === 429 &&
        separateForwardedClient.statusCode === 200,
      'Trusted proxy client-IP rate-limit isolation failed',
      errors
    );

    const untrustedForwardedProxy = createProxyServer({
      rateLimitMax: 1,
      rateLimitWindowMs: 60_000,
      trustedProxyIps: ['203.0.113.10'],
    });
    await callProxy(untrustedForwardedProxy, 'GET', '/api/health', {
      'x-test-ip': '198.51.100.70',
      'x-forwarded-for': '198.51.100.71',
    });
    const spoofedForwardedIp = await callProxy(
      untrustedForwardedProxy,
      'GET',
      '/api/health',
      {
        'x-test-ip': '198.51.100.70',
        'x-forwarded-for': '198.51.100.72',
      }
    );
    assert(
      spoofedForwardedIp.statusCode === 429,
      'Untrusted X-Forwarded-For header must not bypass peer rate limiting',
      errors
    );

    const longUrl = await callProxy(proxy, 'GET', `/api/health?${'x'.repeat(2050)}`);
    assert(longUrl.statusCode === 414, 'Proxy oversized URL check failed', errors);

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (urlStr) => {
      const parsed = new URL(String(urlStr), 'http://127.0.0.1');
      const r = await callProxy(proxy, 'GET', parsed.pathname + parsed.search);
      return new Response(r.body, { status: r.statusCode, headers: r.headers });
    };
    try {
      const httpAdapter = createHttpCinemaAdapter({ baseUrl: 'http://127.0.0.1:8787/api' });
      let ok501 = false;
      try {
        await httpAdapter.getMovies();
      } catch (e) {
        ok501 = e instanceof HttpAdapterError && e.status === 501 && e.isUnconfigured;
      }
      assert(ok501, 'HttpAdapter proxy 501 check failed', errors);
    } finally {
      globalThis.fetch = origFetch;
    }
    pass('Phase 4 API Layer', 'Harness latency/retry/clamp + proxy 200/204/405/404/501');

    // --- STAGE 5A: Group Pricing, Persistence Sanitization & Shareable URLs ---
    assert(pricing.clampTicketQuantity(0) === 1, 'clampTicketQuantity(0) should be 1', errors);
    assert(pricing.clampTicketQuantity(99) === 10, 'clampTicketQuantity(99) should be 10', errors);
    assert(pricing.clampTicketQuantity(NaN) === 1, 'clampTicketQuantity(NaN) should be 1', errors);

    for (let qty = 1; qty <= 10; qty++) {
      const gp = pricing.calculateGroupDemoPricing(240, 56, qty);
      assert(gp.perTicket.finalPayableInr === 306, `Per-ticket should stay ₹306 for qty=${qty}`, errors);
      assert(gp.baseTotalInr === 240 * qty, `baseTotal mismatch qty=${qty}`, errors);
      assert(gp.convenienceFeeTotalInr === 56 * qty, `feeTotal mismatch qty=${qty}`, errors);
      assert(gp.taxesTotalInr === 10 * qty, `taxesTotal mismatch qty=${qty}`, errors);
      assert(
        gp.baseTotalInr + gp.convenienceFeeTotalInr + gp.taxesTotalInr === gp.finalPayableTotalInr,
        `Group sum invariant broken for qty=${qty}`,
        errors
      );
      assert(
        gp.finalPayableTotalInr === gp.perTicket.finalPayableInr * qty,
        `Group total !== perTicket * qty for qty=${qty}`,
        errors
      );
    }
    pass('Stage 5A Group Pricing', 'Exact multiplication & invariants for qty 1..10');

    // Persistence sanitization: corrupt, duplicate, stale tax, qty clamp, cap at 4
    const sampleOffers = await demoAdapter.getShowtimeOffers({
      movieId: 'kaveri-gold',
      cityId: 'delhi',
      dateKey: todayKey,
      language: 'Tamil',
    });
    const makeItem = (offer, slot) => ({
      key: `${offer.id}:${slot.id}`,
      movieId: 'kaveri-gold',
      movieTitle: 'Kaveri Gold',
      moviePosterUrl: '/images/poster-kaveri-gold.jpg',
      movieSlug: 'kaveri-gold',
      language: offer.language,
      cinemaId: offer.cinemaId,
      cinemaName: offer.cinemaName,
      cinemaArea: offer.cinemaArea,
      cityId: offer.cityId,
      distanceKm: offer.distanceKm,
      dateKey: offer.dateKey,
      slot,
    });

    const valid1 = makeItem(sampleOffers[0], sampleOffers[0].showtimes[0]);
    const valid2 = makeItem(sampleOffers[1], sampleOffers[1].showtimes[0]);
    const valid3 = makeItem(sampleOffers[2], sampleOffers[2].showtimes[0]);
    const valid4 = makeItem(sampleOffers[3], sampleOffers[3].showtimes[0]);
    const valid5 = makeItem(sampleOffers[4], sampleOffers[4].showtimes[0]);
    // Tamper stale taxesInr / finalPayableInr on valid1 to confirm recomputation
    const tamperedValid1 = {
      ...valid1,
      slot: { ...valid1.slot, taxesInr: 999, finalPayableInr: 99999 },
    };

    const sanitized = share.sanitizePersistedCompareState({
      ticketCount: 14,
      items: [tamperedValid1, valid1, { broken: true }, valid2, valid3, valid4, valid5],
    });
    assert(sanitized.state.ticketCount === 10, 'Persisted qty should clamp to 10', errors);
    assert(sanitized.state.items.length === 4, 'Persisted items should cap at 4', errors);
    assert(sanitized.droppedCount === 3, `Expected 3 dropped entries (dup+broken+5th), got ${sanitized.droppedCount}`, errors);
    const expectedV1 = pricing.calculateDemoPricing(
      valid1.slot.basePriceInr,
      valid1.slot.convenienceFeeInr
    );
    assert(
      sanitized.state.items[0].slot.finalPayableInr === expectedV1.finalPayableInr &&
        sanitized.state.items[0].slot.taxesInr === expectedV1.taxesInr,
      'Sanitizer must recompute stale taxes/finalPayable via calculateDemoPricing',
      errors
    );
    pass('Stage 5A Persistence', 'Sanitizes corrupt/dup/over-cap entries & recomputes stale tax');

    // Share URL encode/decode roundtrip + malformed token handling
    const qs = share.encodeCompareShareQuery([valid1, valid2], 4);
    const parsed = share.parseCompareShareParams(`${qs}&junk=1`);
    assert(parsed.hasShareParams && parsed.ticketCount === 4, 'Share query qty decode failed', errors);
    assert(parsed.refs.length === 2 && parsed.skippedCount === 0, 'Share query refs decode failed', errors);

    const badParsed = share.parseCompareShareParams(
      `?items=bad|token,delhi|kaveri-gold|del-cp-regal|${todayKey}|Tamil|slot0&qty=-3`
    );
    assert(badParsed.refs.length === 1 && badParsed.skippedCount === 1, 'Malformed share token not skipped', errors);
    assert(badParsed.ticketCount === 1, 'Negative share qty should clamp to 1', errors);

    // Hydration: valid refs + outdated/nonexistent/upcoming refs
    const hydration = await share.hydrateSharedComparisonItems(
      [
        ...parsed.refs,
        { cityId: 'delhi', movieId: 'skyline-kites', cinemaId: 'del-cp-regal', dateKey: todayKey, language: 'Hindi', slotId: 'x' },
        { cityId: 'delhi', movieId: 'kaveri-gold', cinemaId: 'nonexistent', dateKey: todayKey, language: 'Tamil', slotId: 'x' },
      ],
      demoAdapter
    );
    assert(hydration.items.length === 2, `Expected 2 hydrated valid items, got ${hydration.items.length}`, errors);
    assert(hydration.skippedCount === 2, `Expected 2 skipped invalid/upcoming items, got ${hydration.skippedCount}`, errors);
    pass('Stage 5A Share URLs', 'Encode/decode roundtrip, malformed & outdated keys safely skipped');

    // Label guard: Confirm "Demo Schedule Label" wording is used in ComparePage & DemoSummaryDrawer
    const compareSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/ComparePage.tsx'),
      'utf8'
    );
    const drawerSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/compare/DemoSummaryDrawer.tsx'),
      'utf8'
    );
    assert(
      compareSrc.includes('Demo Schedule Label') && drawerSrc.includes('Demo Schedule Label'),
      'Stage 5A: Missing "Demo Schedule Label" wording in ComparePage or DemoSummaryDrawer',
      errors
    );
    pass('Stage 5A Honesty Labels', '"Demo Schedule Label" confirmed in ComparePage & SummaryDrawer');

    // --- STAGE 5B: Local Watchlist / Saved Movies & Cinemas ---
    // Add & remove & duplicate prevention
    let wlList = [];
    const add1 = watchlist.toggleSavedId(wlList, 'kaveri-gold');
    assert(add1.saved === true && add1.list.length === 1, 'Watchlist add failed', errors);
    wlList = add1.list;

    const add2 = watchlist.toggleSavedId(wlList, 'deccan-eclipse');
    assert(add2.saved === true && add2.list.length === 2, 'Watchlist second add failed', errors);
    wlList = add2.list;

    // Duplicate prevention via sanitizeWatchlistState
    const dupSan = watchlist.sanitizeWatchlistState({
      movieSlugs: ['kaveri-gold', 'kaveri-gold', 'deccan-eclipse', '   ', 42, 'bad slug!'],
      cinemaIds: ['del-cp-regal', 'del-cp-regal', null, 'bhd-sec6-gateway'],
    });
    assert(
      dupSan.state.movieSlugs.length === 2 &&
        dupSan.state.cinemaIds.length === 2 &&
        dupSan.droppedCount === 6,
      `Watchlist duplicate/corrupt sanitization failed: ${JSON.stringify(dupSan)}`,
      errors
    );

    // Toggle existing item removes it
    const rem1 = watchlist.toggleSavedId(wlList, 'kaveri-gold');
    assert(rem1.saved === false && rem1.list.length === 1 && !rem1.list.includes('kaveri-gold'), 'Watchlist toggle remove failed', errors);

    // Corrupt storage shapes (null, primitive, array, bad nested fields)
    const bad1 = watchlist.sanitizeWatchlistState('corrupt-string');
    const bad2 = watchlist.sanitizeWatchlistState(['not-an-object']);
    const bad3 = watchlist.sanitizeWatchlistState({ movieSlugs: 'nope', cinemaIds: {} });
    assert(
      bad1.state.movieSlugs.length === 0 &&
        bad1.droppedCount === 1 &&
        bad2.state.cinemaIds.length === 0 &&
        bad2.droppedCount === 1 &&
        bad3.droppedCount === 2,
      'Watchlist corrupt storage handling failed',
      errors
    );

    // Cap enforcement (MAX_WATCHLIST_ITEMS = 50)
    const fullList = Array.from({ length: watchlist.MAX_WATCHLIST_ITEMS }, (_, i) => `movie-${i}`);
    const overCap = watchlist.toggleSavedId(fullList, 'movie-overflow');
    assert(
      overCap.limitReached === true && overCap.list.length === watchlist.MAX_WATCHLIST_ITEMS,
      'Watchlist max cap enforcement failed',
      errors
    );

    // Persistence JSON roundtrip
    const persistedJson = JSON.stringify({
      movieSlugs: ['kaveri-gold', 'solaris-nine'],
      cinemaIds: ['mum-lumiere', 'bhd-sec6-gateway'],
    });
    const rehydrated = watchlist.sanitizeWatchlistState(JSON.parse(persistedJson));
    assert(
      rehydrated.droppedCount === 0 &&
        rehydrated.state.movieSlugs.length === 2 &&
        rehydrated.state.cinemaIds.length === 2,
      'Watchlist JSON persistence roundtrip failed',
      errors
    );

    // Unavailable / outdated saved ID separation
    const movieMap = new Map(DEMO_MOVIES.map((m) => [m.slug, m]));
    const resolvedSaved = watchlist.resolveSavedItems(
      ['kaveri-gold', 'retired-old-slug', 'solaris-nine'],
      (slug) => movieMap.get(slug)
    );
    assert(
      resolvedSaved.items.length === 2 &&
        resolvedSaved.missingIds.length === 1 &&
        resolvedSaved.missingIds[0] === 'retired-old-slug',
      'Watchlist unavailable ID separation failed',
      errors
    );

    // Honesty check: SavedPage communicates "Saved on this device"
    const savedPageSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/SavedPage.tsx'),
      'utf8'
    );
    assert(savedPageSrc.includes('Saved on this device'), 'SavedPage missing "Saved on this device" label', errors);
    pass('Stage 5B Watchlist', 'Add/remove/dedup/cap/corrupt-storage/stale-IDs/device label verified');

    // --- STAGE 5C: Interactive Group Fee Calculator ---
    const mumShowMap = await demoAdapter.getShowtimesByCity({ cityId: 'mumbai', dateKey: todayKey });
    let lastDiff = 0;
    let baseUnitDiff = null;

    for (let qty = 1; qty <= 10; qty++) {
      const res = calc.computeGroupFeeComparison({
        showtimesByCinema: mumShowMap,
        movieId: 'kaveri-gold',
        period: 'Evening',
        quantity: qty,
      });
      assert(
        res.status === 'ok' && res.cheapest && res.mostExpensive && res.optionCount >= 2,
        `Stage 5C: expected ok result for Mumbai/kaveri-gold/Evening qty=${qty}`,
        errors
      );
      const low = res.cheapest.pricing;
      const high = res.mostExpensive.pricing;
      assert(
        low.baseTotalInr + low.convenienceFeeTotalInr + low.taxesTotalInr === low.finalPayableTotalInr &&
          high.baseTotalInr + high.convenienceFeeTotalInr + high.taxesTotalInr === high.finalPayableTotalInr,
        `Stage 5C: group sum invariant failed for qty=${qty}`,
        errors
      );
      assert(
        low.finalPayableTotalInr <= high.finalPayableTotalInr,
        `Stage 5C: cheapest exceeded mostExpensive for qty=${qty}`,
        errors
      );
      assert(
        res.differenceGroupInr === high.finalPayableTotalInr - low.finalPayableTotalInr,
        `Stage 5C: differenceGroupInr mismatch for qty=${qty}`,
        errors
      );
      if (baseUnitDiff === null) baseUnitDiff = res.differencePerTicketInr;
      assert(
        res.differenceGroupInr === baseUnitDiff * qty,
        `Stage 5C: difference should scale linearly with qty=${qty}`,
        errors
      );
      lastDiff = res.differenceGroupInr;
    }

    // Missing movie ID returns empty gracefully
    const missingMovie = calc.computeGroupFeeComparison({
      showtimesByCinema: mumShowMap,
      movieId: 'no-such-movie-id',
      period: 'Evening',
      quantity: 4,
    });
    assert(
      missingMovie.status === 'empty' &&
        missingMovie.cheapest === null &&
        missingMovie.mostExpensive === null &&
        missingMovie.differenceGroupInr === 0,
      'Stage 5C: missing movie should return empty result',
      errors
    );

    // Empty / unavailable time window returns empty gracefully
    const emptyWindow = calc.computeGroupFeeComparison({
      showtimesByCinema: {},
      movieId: 'kaveri-gold',
      period: 'Morning',
      quantity: 2,
    });
    assert(
      emptyWindow.status === 'empty' && emptyWindow.optionCount === 0,
      'Stage 5C: empty time window should return empty result',
      errors
    );

    // Static honesty check on GroupFeeCalculator.tsx
    const calcSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/deals/GroupFeeCalculator.tsx'),
      'utf8'
    );
    assert(
      calcSrc.includes('DEMO DATA') &&
        calcSrc.includes('Demo Schedule') &&
        calcSrc.includes('calculateGroupDemoPricing'),
      'Stage 5C: GroupFeeCalculator missing required demo honesty labels or helper',
      errors
    );
    pass(
      'Stage 5C Calculator',
      `qty 1..10 exact scaling (10x diff ₹${lastDiff}), missing/empty windows handled, labels verified`
    );

    // --- PHASE 6A: Safe Demo Data Decoupling & API Readiness ---
    // 1. Direct demoData import scan (only src/services/demoAdapter.ts may import from src/data/)
    const walkTs = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkTs(full));
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    const srcFiles = walkTs(path.join(projectRoot, 'src'));
    const illegalDemoImports = [];
    const illegalRelativeDates = [];
    for (const file of srcFiles) {
      const rel = path.relative(projectRoot, file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      if (
        !rel.startsWith('src/data/') &&
        rel !== 'src/services/demoAdapter.ts' &&
        /from\s+['"][^'"]*data\/demo(Data|Locations|Movies)['"]/.test(content)
      ) {
        illegalDemoImports.push(rel);
      }
      if (/dateKey\s*[:=]\s*['"](today|tomorrow|tue|wed|thu|fri)['"]|useState\(\s*['"]today['"]\s*\)/.test(content)) {
        illegalRelativeDates.push(rel);
      }
    }
    assert(
      illegalDemoImports.length === 0,
      `Phase 6A: illegal direct demo imports found: ${illegalDemoImports.join(', ')}`,
      errors
    );
    assert(
      illegalRelativeDates.length === 0,
      `Phase 6A: legacy relative date keys found in: ${illegalRelativeDates.join(', ')}`,
      errors
    );
    pass('Phase 6A Decoupling', 'Zero direct demoData imports or relative date keys outside adapter/data');

    // 2. sourceMeta on all adapter responses + adapter-provided lowestTotalInr
    const checkSourceMeta = (meta, label) => {
      assert(
        meta &&
          meta.isDemo === true &&
          typeof meta.providerName === 'string' &&
          meta.providerName.length > 0 &&
          typeof meta.fetchedAt === 'string' &&
          !Number.isNaN(Date.parse(meta.fetchedAt)) &&
          meta.isStale === false,
        `Phase 6A: invalid sourceMeta on ${label}`,
        errors
      );
    };
    const metaCities = await demoAdapter.getCities();
    checkSourceMeta(metaCities[0]?.sourceMeta, 'city');
    const metaMovies = await demoAdapter.getMovies({ cityId: 'mumbai' });
    checkSourceMeta(metaMovies[0]?.sourceMeta, 'movie');
    const metaSingle = await demoAdapter.getMovieBySlug('kaveri-gold', { cityId: 'mumbai' });
    checkSourceMeta(metaSingle?.sourceMeta, 'movieBySlug');
    const metaCinemas = await demoAdapter.getCinemasByCity({ cityId: 'mumbai' });
    checkSourceMeta(metaCinemas[0]?.sourceMeta, 'cinema');
    const metaOffers = await demoAdapter.getShowtimeOffers({
      movieId: 'kaveri-gold',
      cityId: 'mumbai',
      dateKey: todayKey,
      language: 'Tamil',
    });
    checkSourceMeta(metaOffers[0]?.sourceMeta, 'offer');
    const metaDeals = await demoAdapter.getDealsByCity('mumbai');
    checkSourceMeta(metaDeals[0]?.sourceMeta, 'deal');
    const metaShowEntries = Object.values(
      await demoAdapter.getShowtimesByCity({ cityId: 'mumbai', dateKey: todayKey })
    ).flat();
    checkSourceMeta(metaShowEntries[0]?.sourceMeta, 'showtimeEntry');

    for (const m of metaMovies) {
      if (m.releaseStatus === 'coming_soon') {
        assert(m.lowestTotalInr === null, `Phase 6A: coming_soon ${m.slug} should have null lowestTotalInr`, errors);
      } else {
        const expected = dd.getMovieLowestDemoTotal(m, 'mumbai', todayKey);
        assert(
          expected && m.lowestTotalInr === expected.lowestFinalInr && m.lowestTotalCityId === 'mumbai',
          `Phase 6A: movie.lowestTotalInr mismatch for ${m.slug}`,
          errors
        );
      }
    }
    pass('Phase 6A SourceMeta', 'isDemo/providerName/fetchedAt/isStale + Movie.lowestTotalInr verified');

    // 3. Asia/Kolkata ISO dates & calendar validation & invalid date guard
    assert(dates.isValidIsoDateKey(todayKey), `Invalid todayKey: ${todayKey}`, errors);
    assert(
      dates.getTodayIstDateKey(new Date('2026-12-20T18:25:00Z')) === '2026-12-20' &&
        dates.getTodayIstDateKey(new Date('2026-12-20T18:35:00Z')) === '2026-12-21',
      'Phase 6A: IST midnight boundary conversion failed',
      errors
    );
    assert(
      dates.isValidIsoDateKey('2024-02-29') &&
        !dates.isValidIsoDateKey('2026-02-29') &&
        !dates.isValidIsoDateKey('2026-02-30') &&
        !dates.isValidIsoDateKey('2026-13-01') &&
        !dates.isValidIsoDateKey('today') &&
        !dates.isValidIsoDateKey('tomorrow') &&
        !dates.isValidIsoDateKey('fri'),
      'Phase 6A: isValidIsoDateKey calendar/legacy checks failed',
      errors
    );
    const upcomingDates = await demoAdapter.getDates();
    assert(
      upcomingDates.length === 6 &&
        upcomingDates.every((d) => dates.isValidIsoDateKey(d.key)) &&
        upcomingDates[0].key === todayKey &&
        upcomingDates[0].dayLabel === 'Today',
      'Phase 6A: getDates() did not return 6 real IST ISO dates',
      errors
    );
    assert(
      (await demoAdapter.getShowtimeOffers({ movieId: 'kaveri-gold', cityId: 'mumbai', dateKey: 'today', language: 'Tamil' })).length === 0 &&
        Object.keys(await demoAdapter.getShowtimesByCity({ cityId: 'mumbai', dateKey: '2026-02-30' })).length === 0,
      'Phase 6A: invalid/legacy dateKey should return empty offers/showtimes',
      errors
    );
    pass('Phase 6A IST Dates', `Asia/Kolkata rollover, leap year, and 6-day ISO strip (${todayKey})`);

    // 4. Legacy share links, past dates & invalid date keys fail safely
    const legacyShare = share.parseCompareShareParams(
      `?items=delhi|kaveri-gold|del-cp-regal|today|Tamil|slot0,delhi|kaveri-gold|del-cp-regal|tomorrow|Tamil|slot0,delhi|kaveri-gold|del-cp-regal|fri|Tamil|slot0,delhi|kaveri-gold|del-cp-regal|2020-01-01|Tamil|slot0,delhi|kaveri-gold|del-cp-regal|2026-02-30|Tamil|slot0`
    );
    assert(
      legacyShare.refs.length === 0 && legacyShare.skippedCount === 5,
      `Phase 6A: expected 0 refs & 5 skipped for legacy/invalid dates, got ${JSON.stringify(legacyShare)}`,
      errors
    );
    const legacyPersisted = share.sanitizePersistedCompareState({
      ticketCount: 2,
      items: [
        { ...valid1, dateKey: 'today' },
        { ...valid1, dateKey: '2020-01-01' },
        { ...valid1, dateKey: '2026-02-30' },
        valid1,
      ],
    });
    assert(
      legacyPersisted.state.items.length === 1 && legacyPersisted.droppedCount === 3,
      `Phase 6A: expected persisted sanitizer to drop 3 legacy/past/invalid date entries, got ${legacyPersisted.droppedCount}`,
      errors
    );
    const legacyHydration = await share.hydrateSharedComparisonItems(
      [
        { cityId: 'delhi', movieId: 'kaveri-gold', cinemaId: 'del-cp-regal', dateKey: 'today', language: 'Tamil', slotId: 'x' },
        { cityId: 'delhi', movieId: 'kaveri-gold', cinemaId: 'del-cp-regal', dateKey: '2020-01-01', language: 'Tamil', slotId: 'x' },
        { cityId: 'delhi', movieId: 'kaveri-gold', cinemaId: 'del-cp-regal', dateKey: '2026-02-30', language: 'Tamil', slotId: 'x' },
      ],
      demoAdapter
    );
    assert(
      legacyHydration.items.length === 0 && legacyHydration.skippedCount === 3,
      'Phase 6A: hydrateSharedComparisonItems failed to skip legacy/past/invalid dates',
      errors
    );
    pass('Phase 6A Legacy Share Guard', 'Old relative, past & invalid date links safely skipped');

    // 5. AbortSignal cancellation across demoAdapter, mockHarness, and httpAdapter
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    let demoAborted = false;
    try {
      await demoAdapter.getMovies({ signal: alreadyAborted.signal });
    } catch (e) {
      demoAborted = isAbortError(e);
    }
    assert(demoAborted, 'Phase 6A: demoAdapter did not reject aborted signal with AbortError', errors);

    const abortHarness = createMockHarnessAdapter(demoAdapter, { latencyMs: 500, errorRate: 0 });
    abortHarness.clearCallLog();
    const midAbort = new AbortController();
    const abortStart = Date.now();
    setTimeout(() => midAbort.abort(), 30);
    let harnessAborted = false;
    try {
      await abortHarness.getMovies({ signal: midAbort.signal });
    } catch (e) {
      harnessAborted = isAbortError(e);
    }
    const abortElapsed = Date.now() - abortStart;
    assert(
      harnessAborted && abortElapsed < 250 && abortHarness.getCallLog().length === 0,
      `Phase 6A: mockHarness abort check failed (aborted=${harnessAborted}, elapsed=${abortElapsed}ms, logs=${abortHarness.getCallLog().length})`,
      errors
    );

    const origFetch2 = globalThis.fetch;
    try {
      let seenQuery = '';
      globalThis.fetch = async (urlStr, init) => {
        seenQuery = String(urlStr);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(
              new Response(
                JSON.stringify([
                  {
                    ...DEMO_MOVIES[0],
                    isDemo: false,
                    sourceMeta: {
                      isDemo: false,
                      providerName: 'Authorized Partner Sandbox',
                      fetchedAt: new Date().toISOString(),
                      isStale: false,
                    },
                  },
                ]),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            );
          }, 120);
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      };

      const httpCancelAdapter = createHttpCinemaAdapter({
        baseUrl: 'http://127.0.0.1:8787/api',
        timeoutMs: 1000,
      });
      const callerController = new AbortController();
      setTimeout(() => callerController.abort(), 25);
      let httpCallerAborted = false;
      try {
        await httpCancelAdapter.getMovies({ cityId: 'mumbai', dateKey: todayKey, signal: callerController.signal });
      } catch (e) {
        httpCallerAborted = isAbortError(e) && !(e instanceof HttpAdapterError);
      }
      assert(httpCallerAborted, 'Phase 6A: httpAdapter should rethrow caller abort as AbortError (not 504)', errors);

      const liveMovies = await httpCancelAdapter.getMovies({ cityId: 'mumbai', dateKey: todayKey });
      assert(
        seenQuery.includes('cityId=mumbai') &&
          seenQuery.includes(`dateKey=${todayKey}`) &&
          liveMovies[0]?.sourceMeta?.isDemo === false &&
          liveMovies[0]?.sourceMeta?.providerName === 'Authorized Partner Sandbox',
        'Phase 6A: httpAdapter failed to forward query params or preserve live sourceMeta',
        errors
      );

      const httpTimeoutAdapter = createHttpCinemaAdapter({
        baseUrl: 'http://127.0.0.1:8787/api',
        timeoutMs: 25,
      });
      let httpTimedOut = false;
      try {
        await httpTimeoutAdapter.getMovies();
      } catch (e) {
        httpTimedOut = e instanceof HttpAdapterError && e.status === 504;
      }
      assert(httpTimedOut, 'Phase 6A: httpAdapter timeout should throw HttpAdapterError(504)', errors);
    } finally {
      globalThis.fetch = origFetch2;
    }
    pass('Phase 6A AbortSignal', 'demoAdapter, mockHarness mid-flight, httpAdapter cancel vs 504 & live meta');

    // --- STAGE B: Metadata Preview UI & Client ---
    const { fetchMetadataPreview, MetadataPreviewError } = await vite.ssrLoadModule(
      '/src/services/metadataPreviewClient.ts'
    );
    const origFetchPreview = globalThis.fetch;
    try {
      // 1. Fresh 200 payload
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            providerName: 'tmdb',
            dataSource: 'provider',
            isDemo: false,
            fetchedAt: '2026-12-27T12:00:00.000Z',
            attributionText:
              'This product uses the TMDB API but is not endorsed or certified by TMDB.',
            attributionUrl: 'https://www.themoviedb.org/',
            movies: [
              {
                externalId: '12345',
                movieKey: 'tmdb-12345',
                slug: 'sample-tmdb-12345',
                title: 'Sample External Film',
                tagline: '',
                overview: '',
                releaseDate: '2026-12-10',
                releaseStatus: 'now_showing',
                genres: ['Drama'],
                originalLanguage: 'hi',
                primaryLanguage: 'Hindi',
                languages: ['Hindi'],
                posterPath: null,
                backdropPath: null,
                posterUrl: null,
                backdropUrl: null,
                rating: null,
                durationMinutes: null,
                certification: null,
                director: '',
                cast: [],
                dataSource: 'provider',
                isDemo: false,
                providerName: 'tmdb',
              },
            ],
            duplicatesSkipped: 0,
            invalidRecords: [],
            sourceMeta: {
              isDemo: false,
              providerName: 'tmdb',
              fetchedAt: '2026-12-27T12:00:00.000Z',
              isStale: false,
              attributionText:
                'This product uses the TMDB API but is not endorsed or certified by TMDB.',
              attributionUrl: 'https://www.themoviedb.org/',
              pricingCompleteness: 'none',
            },
            cache: { hit: true, ttlMs: 900000, isStale: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      const okPreview = await fetchMetadataPreview({ baseUrl: 'http://127.0.0.1:8787/api' });
      assert(
        okPreview.isDemo === false &&
          okPreview.cache.hit === true &&
          okPreview.movies.length === 1 &&
          okPreview.movies[0].certification === null &&
          okPreview.movies[0].durationMinutes === null,
        'Stage B: preview client failed to preserve exact nullable fields',
        errors
      );

      // 2. Unconfigured 501
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            error: 'MISSING_CREDENTIALS',
            message: 'TMDB integration disabled.',
            isDemo: false,
            isStale: true,
            fetchedAt: null,
          }),
          { status: 501, headers: { 'Content-Type': 'application/json' } }
        );
      let got501 = false;
      try {
        await fetchMetadataPreview({ baseUrl: 'http://127.0.0.1:8787/api' });
      } catch (e) {
        got501 = e instanceof MetadataPreviewError && e.isUnconfigured && e.isStale && e.fetchedAt === null;
      }
      assert(got501, 'Stage B: expected 501 unconfigured MetadataPreviewError', errors);

      // 3. Stale 503 preserves previous fetchedAt
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            error: 'UPSTREAM_ERROR',
            message: 'Refresh failed.',
            isDemo: false,
            isStale: true,
            fetchedAt: '2026-12-27T11:30:00.000Z',
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      let gotStale503 = false;
      try {
        await fetchMetadataPreview({ baseUrl: 'http://127.0.0.1:8787/api' });
      } catch (e) {
        gotStale503 =
          e instanceof MetadataPreviewError &&
          e.status === 503 &&
          e.isStale === true &&
          e.fetchedAt === '2026-12-27T11:30:00.000Z';
      }
      assert(gotStale503, 'Stage B: stale error must preserve previous fetchedAt', errors);

      // 4. Unexpected demo/bad payload rejected (never silently renders demo data)
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ isDemo: true, movies: [] }), { status: 200 });
      let rejectedDemoPayload = false;
      try {
        await fetchMetadataPreview({ baseUrl: 'http://127.0.0.1:8787/api' });
      } catch (e) {
        rejectedDemoPayload = e instanceof MetadataPreviewError && e.status === 502;
      }
      assert(rejectedDemoPayload, 'Stage B: preview client must reject isDemo=true payloads', errors);

      // 5. Caller abort vs timeout (504)
      globalThis.fetch = async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      const previewAbort = new AbortController();
      setTimeout(() => previewAbort.abort(), 20);
      let previewAborted = false;
      try {
        await fetchMetadataPreview({
          baseUrl: 'http://127.0.0.1:8787/api',
          signal: previewAbort.signal,
          timeoutMs: 1000,
        });
      } catch (e) {
        previewAborted = isAbortError(e) && !(e instanceof MetadataPreviewError);
      }
      assert(previewAborted, 'Stage B: caller abort must rethrow AbortError', errors);

      let previewTimedOut = false;
      try {
        await fetchMetadataPreview({
          baseUrl: 'http://127.0.0.1:8787/api',
          timeoutMs: 20,
        });
      } catch (e) {
        previewTimedOut = e instanceof MetadataPreviewError && e.status === 504 && e.isStale;
      }
      assert(previewTimedOut, 'Stage B: timeout must throw MetadataPreviewError(504, isStale)', errors);
    } finally {
      globalThis.fetch = origFetchPreview;
    }

    // Static checks for honesty labels, feature flag gating, and zero secrets/booking fields
    const previewCardSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/metadata/MetadataPreviewCard.tsx'),
      'utf8'
    );
    const previewPageSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/MetadataPreviewPage.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(projectRoot, 'src/App.tsx'), 'utf8');
    assert(
      previewCardSrc.includes('Not provided') &&
        previewCardSrc.includes('Unverified') &&
        previewCardSrc.includes('Metadata Only') &&
        !/finalPayable|basePrice|convenienceFee|ticketPrice|Book Now|₹/.test(previewCardSrc),
      'Stage B: MetadataPreviewCard missing honest labels or contains pricing/booking fields',
      errors
    );
    assert(
      previewPageSrc.includes('SourceAttribution') &&
        previewPageSrc.includes('DataErrorState') &&
        previewPageSrc.includes('AbortController'),
      'Stage B: MetadataPreviewPage missing attribution, error state, or AbortController',
      errors
    );
    assert(
      appSrc.includes("VITE_ENABLE_METADATA_PREVIEW === 'true'") &&
        appSrc.includes('ENABLE_METADATA_PREVIEW &&'),
      'Stage B: /metadata-preview route must stay disabled by default behind feature flag',
      errors
    );
    pass('Stage B Metadata Preview', 'Client 200/501/stale-503/502/abort/504, honest labels & flag-gated route');

    // --- STAGE C: Manual Metadata Review Dashboard ---
    const {
      fetchPendingReviews,
      fetchCanonicalProviderMovies,
      fetchReviewHistory,
      submitReviewDecision,
      MetadataReviewApiError,
    } = await vite.ssrLoadModule('/src/services/metadataReviewClient.ts');
    const { createTmdbMovieMatchReview } = await import(
      '../server/providers/tmdb/matching.mjs'
    );

    const reviewToken = 'stage_c_test_memory_only_token_xyz';
    const providerMovieUuid = '22222222-3333-4444-8555-666666666666';
    const demoMovieUuid = '88888888-3333-4444-8555-666666666666';
    const reviewDbRows = [];
    const fakeReviewMovies = [
      {
        id: providerMovieUuid,
        movie_key: 'tmdb-901',
        slug: 'provider-film-901',
        title: 'Provider Film',
        release_date: '2026-12-12',
        primary_language: 'Hindi',
        certification: 'UA 13+',
        duration_minutes: 135,
        release_status: 'now_showing',
        provider_name: 'tmdb',
        data_source: 'provider',
        is_demo: false,
      },
      {
        id: demoMovieUuid,
        movie_key: 'kaveri-gold',
        slug: 'kaveri-gold',
        title: 'Kaveri Gold',
        data_source: 'demo',
        is_demo: true,
      },
    ];
    const fakeMetaRows = [
      {
        provider_name: 'tmdb',
        external_id: '901',
        title: 'Provider Film',
        release_date: '2026-12-12',
        original_language: 'hi',
        overview: 'Verified test overview',
        genres: [{ id: 18, name: 'Drama' }],
        poster_path: null,
        backdrop_path: null,
        attribution_text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
        attribution_url: 'https://www.themoviedb.org/',
        fetched_at: '2026-12-28T05:00:00.000Z',
        raw_format: {},
        review_status: null,
        review_note: null,
        reviewed_at: null,
      },
    ];
    const reviewPool = {
      async query(sql, params = []) {
        const text = String(sql);
        if (/SELECT metadata\.provider_name/i.test(text)) {
          return { rows: fakeMetaRows };
        }
        if (/FROM movies[\s\S]*ILIKE/i.test(text)) {
          const needle = String(params[0] ?? '').replace(/^%|%$/g, '').toLowerCase();
          return {
            rows: fakeReviewMovies.filter(
              (m) =>
                m.data_source === 'provider' &&
                m.is_demo === false &&
                m.title.toLowerCase().includes(needle)
            ),
          };
        }
        if (/SELECT id, movie_key, slug, title/i.test(text) && /FROM movies/i.test(text)) {
          return {
            rows: fakeReviewMovies.filter((m) => m.data_source === 'provider' && m.is_demo === false),
          };
        }
        if (/FROM provider_movie_match_reviews AS review/i.test(text)) {
          const statusFilter = text.includes('WHERE review.review_status = $1') ? params[0] : 'all';
          const items = reviewDbRows.map((r) => ({
            ...r,
            metadata_title: 'Provider Film',
            metadata_release_date: '2026-12-12',
            metadata_original_language: 'hi',
            canonical_movie_key: r.canonical_movie_id ? 'tmdb-901' : null,
            canonical_slug: r.canonical_movie_id ? 'provider-film-901' : null,
            canonical_title: r.canonical_movie_id ? 'Provider Film' : null,
          }));
          return {
            rows: statusFilter === 'all' ? items : items.filter((i) => i.review_status === statusFilter),
          };
        }
        if (/SELECT provider_name, external_id[\s\S]*FROM provider_movie_metadata/i.test(text)) {
          return { rows: fakeMetaRows.filter((r) => r.external_id === params[1]) };
        }
        if (/SELECT id FROM movies/i.test(text)) {
          return {
            rows: fakeReviewMovies.filter(
              (m) => m.id === params[0] && m.data_source === 'provider' && m.is_demo === false
            ),
          };
        }
        if (/INSERT INTO provider_movie_match_reviews/i.test(text)) {
          const row = {
            provider_name: params[0],
            external_id: params[1],
            canonical_movie_id: params[2],
            review_status: params[3],
            review_note: params[4],
            reviewed_at: '2026-12-28T06:00:00.000Z',
          };
          reviewDbRows.length = 0;
          reviewDbRows.push(row);
          return { rows: [row] };
        }
        return { rows: [] };
      },
      async connect() {
        return { query: this.query.bind(this), release() {} };
      },
    };

    const { AuthError } = await import('../server/auth/sessionService.mjs');
    const reviewProxy = createProxyServer({
      autoConnectDb: false,
      authService: {
        async authenticateSession(token) {
          if (token !== reviewToken) {
            throw new AuthError('UNAUTHORIZED', 401, 'Session is invalid or has been revoked.');
          }
          return {
            sessionId: 'sess-stage-c',
            expiresAt: '2026-12-28T20:00:00.000Z',
            user: {
              id: '66666666-3333-4444-8555-666666666666',
              email: 'reviewer@example.com',
              displayName: 'Stage C Reviewer',
              role: 'reviewer',
            },
          };
        },
      },
      matchingService: createTmdbMovieMatchReview({ pool: reviewPool }),
    });
    const origFetchReview = globalThis.fetch;
    globalThis.fetch = async (urlStr, init = {}) => {
      const parsed = new URL(String(urlStr), 'http://127.0.0.1');
      const { EventEmitter } = await import('node:events');
      return new Promise((resolve) => {
        const req = new EventEmitter();
        req.method = init.method || 'GET';
        req.url = parsed.pathname + parsed.search;
        req.headers = Object.fromEntries(
          Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
        );
        req.socket = { remoteAddress: '127.0.0.1' };
        req.destroy = () => {};
        let code = 200;
        let hdrs = {};
        let body = '';
        const res = {
          writeHead(c, h = {}) {
            code = c;
            hdrs = h;
          },
          end(chunk) {
            if (chunk) body += chunk;
            resolve(new Response(body, { status: code, headers: hdrs }));
          },
        };
        reviewProxy.emit('request', req, res);
        queueMicrotask(() => {
          if (init.body) req.emit('data', Buffer.from(String(init.body), 'utf8'));
          req.emit('end');
        });
      });
    };

    try {
      // 1. Auth error (401) & empty token guard without leaking token
      let emptyTokenRejected = false;
      try {
        await fetchPendingReviews({ token: '   ', baseUrl: 'http://127.0.0.1:8787/api' });
      } catch (e) {
        emptyTokenRejected = e instanceof MetadataReviewApiError && e.isUnauthorized;
      }
      assert(emptyTokenRejected, 'Stage C: empty token must fail with 401', errors);

      let badTokenRejected = false;
      try {
        await fetchPendingReviews({
          token: 'wrong_review_token_abc',
          baseUrl: 'http://127.0.0.1:8787/api',
        });
      } catch (e) {
        badTokenRejected =
          e instanceof MetadataReviewApiError &&
          e.isUnauthorized &&
          !e.message.includes('wrong_review_token_abc');
      }
      assert(badTokenRejected, 'Stage C: wrong token must return redacted 401', errors);

      // 2. Pending & canonical provider-only movie listing
      const pend = await fetchPendingReviews({
        token: reviewToken,
        baseUrl: 'http://127.0.0.1:8787/api',
      });
      assert(pend.items.length === 1 && pend.items[0].external_id === '901', 'Stage C: pending fetch failed', errors);

      const canonAll = await fetchCanonicalProviderMovies({
        token: reviewToken,
        baseUrl: 'http://127.0.0.1:8787/api',
      });
      assert(
        canonAll.items.length === 1 && canonAll.items[0].id === providerMovieUuid,
        'Stage C: canonical listing must exclude demo movies',
        errors
      );

      // 3. Approve valid match & check history tab filter
      const approvedRes = await submitReviewDecision({
        token: reviewToken,
        baseUrl: 'http://127.0.0.1:8787/api',
        payload: {
          externalId: '901',
          decision: 'approve',
          canonicalMovieId: providerMovieUuid,
          reviewNote: 'Verified manually in Stage C test.',
        },
      });
      assert(
        approvedRes.review.review_status === 'approved' && approvedRes.mutatesCanonicalMovies === false,
        'Stage C: approve decision failed',
        errors
      );
      const histApproved = await fetchReviewHistory({
        token: reviewToken,
        status: 'approved',
        baseUrl: 'http://127.0.0.1:8787/api',
      });
      const histRejectedAfterApprove = await fetchReviewHistory({
        token: reviewToken,
        status: 'rejected',
        baseUrl: 'http://127.0.0.1:8787/api',
      });
      assert(
        histApproved.items.length === 1 && histRejectedAfterApprove.items.length === 0,
        'Stage C: approved history filter failed',
        errors
      );

      // 4. Reject match with note & check history tab filter
      const rejectedRes = await submitReviewDecision({
        token: reviewToken,
        baseUrl: 'http://127.0.0.1:8787/api',
        payload: {
          externalId: '901',
          decision: 'reject',
          canonicalMovieId: null,
          reviewNote: 'Different release.',
        },
      });
      assert(rejectedRes.review.review_status === 'rejected', 'Stage C: reject decision failed', errors);
      const histAll = await fetchReviewHistory({
        token: reviewToken,
        status: 'all',
        baseUrl: 'http://127.0.0.1:8787/api',
      });
      assert(
        histAll.items.length === 1 && histAll.items[0].review_note === 'Different release.',
        'Stage C: all history fetch after reject failed',
        errors
      );

      // 5. Demo canonical UUID rejected by backend (422)
      let demoApprovedRejected = false;
      try {
        await submitReviewDecision({
          token: reviewToken,
          baseUrl: 'http://127.0.0.1:8787/api',
          payload: {
            externalId: '901',
            decision: 'approve',
            canonicalMovieId: demoMovieUuid,
            reviewNote: null,
          },
        });
      } catch (e) {
        demoApprovedRejected = e instanceof MetadataReviewApiError && e.status === 422;
      }
      assert(demoApprovedRejected, 'Stage C: backend must reject demo UUID with 422', errors);

      // 6. Client-side invalid payload guards
      const invalidCases = [
        { externalId: 'bad', decision: 'reject', canonicalMovieId: null, reviewNote: null },
        { externalId: '901', decision: 'approve', canonicalMovieId: 'not-uuid', reviewNote: null },
        { externalId: '901', decision: 'reject', canonicalMovieId: providerMovieUuid, reviewNote: null },
        { externalId: '901', decision: 'reject', canonicalMovieId: null, reviewNote: 'x'.repeat(501) },
      ];
      for (const badPayload of invalidCases) {
        let caught = false;
        try {
          await submitReviewDecision({
            token: reviewToken,
            baseUrl: 'http://127.0.0.1:8787/api',
            payload: badPayload,
          });
        } catch (e) {
          caught = e instanceof MetadataReviewApiError && e.status === 400;
        }
        assert(caught, `Stage C: invalid payload not rejected: ${JSON.stringify(badPayload)}`, errors);
      }

      let badQueryRejected = false;
      try {
        await fetchCanonicalProviderMovies({
          token: reviewToken,
          query: 'a'.repeat(101),
          baseUrl: 'http://127.0.0.1:8787/api',
        });
      } catch (e) {
        badQueryRejected = e instanceof MetadataReviewApiError && e.status === 400;
      }
      assert(badQueryRejected, 'Stage C: query > 100 chars must be rejected', errors);

      // 7. Reject unexpected isDemo=true payload (502)
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ isDemo: true, items: [] }), { status: 200 });
      let badDemoShape = false;
      try {
        await fetchPendingReviews({ token: reviewToken, baseUrl: 'http://127.0.0.1:8787/api' });
      } catch (e) {
        badDemoShape = e instanceof MetadataReviewApiError && e.status === 502;
      }
      assert(badDemoShape, 'Stage C: must reject isDemo=true review response', errors);
    } finally {
      globalThis.fetch = origFetchReview;
    }

    // 8. Static security & feature-flag checks
    const reviewClientSrc = fs.readFileSync(
      path.join(projectRoot, 'src/services/metadataReviewClient.ts'),
      'utf8'
    );
    const reviewPageSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/MetadataReviewPage.tsx'),
      'utf8'
    );
    const appSrcStageC = fs.readFileSync(path.join(projectRoot, 'src/App.tsx'), 'utf8');
    assert(
      !/localStorage\.|sessionStorage\.|document\.cookie/.test(reviewClientSrc) &&
        !/localStorage\.|sessionStorage\.|document\.cookie/.test(reviewPageSrc) &&
        !/CINECOMPARE_REVIEW_ADMIN_TOKEN|TMDB_API_READ_TOKEN|TMDB_READ_ACCESS_TOKEN/.test(
          reviewClientSrc + reviewPageSrc
        ),
      'Stage C: token persistence or server secret detected in review frontend files',
      errors
    );
    assert(
      appSrcStageC.includes("VITE_ENABLE_METADATA_REVIEW === 'true'") &&
        appSrcStageC.includes('ENABLE_METADATA_REVIEW &&') &&
        appSrcStageC.includes('/admin/metadata-review'),
      'Stage C: /admin/metadata-review route must stay disabled by default behind feature flag',
      errors
    );
    pass(
      'Stage C Manual Review Dashboard',
      'Approve/reject/history/401/422/validation/isDemo-guard, zero storage/secrets & flag-gated route'
    );

    // --- STAGE D2: Admin Auth Frontend (Login, RBAC, Logout, Expiry & Storage Safety) ---
    const {
      loginAdmin,
      fetchAdminSession,
      logoutAdmin,
      revokeAdminSessions,
      AdminAuthApiError,
    } = await vite.ssrLoadModule('/src/services/adminAuthClient.ts');
    const { fetchAuditLogs } = await vite.ssrLoadModule('/src/services/metadataReviewClient.ts');
    const { createAdminAuthService } = await import('../server/auth/sessionService.mjs');
    const { createAuditLogService } = await import('../server/auth/auditLog.mjs');
    const { Readable } = await import('node:stream');

    let d2ClockMs = Date.parse('2026-12-28T10:00:00.000Z');
    let d2Seq = 1;
    const d2Users = new Map();
    const d2UsersByEmail = new Map();
    const d2Sessions = new Map();
    const d2Audit = [];
    const d2Pool = {
      async query(sql, params = []) {
        const text = String(sql);
        if (/INSERT INTO admin_users/i.test(text)) {
          const id = `00000000-0000-4000-9000-${String(d2Seq++).padStart(12, '0')}`;
          const row = {
            id,
            email: params[0],
            display_name: params[1],
            password_hash: params[2],
            role: params[3],
            is_active: true,
            failed_login_attempts: 0,
            locked_until: null,
            last_login_at: null,
            created_at: new Date(d2ClockMs).toISOString(),
          };
          d2Users.set(id, row);
          d2UsersByEmail.set(row.email, row);
          return { rows: [row] };
        }
        if (/SELECT id, email, display_name, password_hash/i.test(text)) {
          const u = d2UsersByEmail.get(params[0]);
          return { rows: u ? [{ ...u }] : [] };
        }
        if (/UPDATE admin_users[\s\S]*failed_login_attempts = \$2/i.test(text)) {
          const u = d2Users.get(params[0]);
          if (u) {
            u.failed_login_attempts = params[1];
            u.locked_until = params[2];
          }
          return { rows: [] };
        }
        if (/UPDATE admin_users[\s\S]*last_login_at = \$2/i.test(text)) {
          const u = d2Users.get(params[0]);
          if (u) {
            u.failed_login_attempts = 0;
            u.locked_until = null;
            u.last_login_at = params[1];
          }
          return { rows: [] };
        }
        if (/INSERT INTO admin_sessions/i.test(text)) {
          const id = `d2-sess-${d2Seq++}`;
          const row = {
            id,
            user_id: params[0],
            token_hash: params[1],
            expires_at: params[2],
            revoked_at: null,
            last_seen_at: params[3],
          };
          d2Sessions.set(row.token_hash, row);
          return { rows: [{ id: row.id, expires_at: row.expires_at }] };
        }
        if (/FROM admin_sessions AS s[\s\S]*JOIN admin_users AS u/i.test(text)) {
          const s = d2Sessions.get(params[0]);
          const u = s ? d2Users.get(s.user_id) : null;
          if (!s || !u) return { rows: [] };
          return {
            rows: [
              {
                session_id: s.id,
                user_id: s.user_id,
                expires_at: s.expires_at,
                revoked_at: s.revoked_at,
                last_seen_at: s.last_seen_at,
                id: u.id,
                email: u.email,
                display_name: u.display_name,
                role: u.role,
                is_active: u.is_active,
              },
            ],
          };
        }
        if (/UPDATE admin_sessions[\s\S]*revoked_at = \$2[\s\S]*WHERE id = \$1/i.test(text)) {
          for (const s of d2Sessions.values()) if (s.id === params[0]) s.revoked_at = params[1];
          return { rows: [] };
        }
        if (/UPDATE admin_sessions SET last_seen_at/i.test(text)) {
          for (const s of d2Sessions.values()) if (s.id === params[0]) s.last_seen_at = params[1];
          return { rows: [] };
        }
        if (/UPDATE admin_sessions[\s\S]*WHERE token_hash = \$1/i.test(text)) {
          const s = d2Sessions.get(params[0]);
          if (s && s.revoked_at === null) {
            s.revoked_at = params[1];
            return { rows: [{ id: s.id, user_id: s.user_id }] };
          }
          return { rows: [] };
        }
        if (/UPDATE admin_sessions[\s\S]*WHERE user_id = \$1/i.test(text)) {
          const out = [];
          for (const s of d2Sessions.values()) {
            if (s.user_id === params[0] && s.revoked_at === null) {
              s.revoked_at = params[1];
              out.push({ id: s.id });
            }
          }
          return { rows: out };
        }
        if (/INSERT INTO admin_audit_logs/i.test(text)) {
          const entry = {
            id: `d2-audit-${d2Seq++}`,
            actor_user_id: params[0],
            actor_email: params[1],
            actor_role: params[2],
            action: params[3],
            target_type: params[4],
            target_id: params[5],
            previous_state: params[6] ? JSON.parse(params[6]) : null,
            new_state: params[7] ? JSON.parse(params[7]) : null,
            metadata: JSON.parse(params[9] || '{}'),
            created_at: new Date(d2ClockMs).toISOString(),
          };
          d2Audit.unshift(entry);
          return { rows: [entry] };
        }
        if (/FROM admin_audit_logs/i.test(text)) {
          return { rows: d2Audit.slice(0, params[params.length - 1]) };
        }
        return { rows: [] };
      },
      async connect() {
        return { query: this.query.bind(this), release() {} };
      },
    };
    const d2AuditSvc = createAuditLogService({ pool: d2Pool });
    const d2AuthSvc = createAdminAuthService({
      pool: d2Pool,
      auditLog: d2AuditSvc,
      nowFn: () => d2ClockMs,
      sessionTtlMs: 60 * 60 * 1000,
      idleTimeoutMs: 10 * 60 * 1000,
      maxFailedLogins: 5,
    });
    const d2Viewer = await d2AuthSvc.createAdminUser({
      email: 'viewer-d2@example.com',
      displayName: 'Viewer D2',
      password: 'Viewer-D2-Strong-Pass!',
      role: 'viewer',
    });
    const d2Reviewer = await d2AuthSvc.createAdminUser({
      email: 'reviewer-d2@example.com',
      displayName: 'Reviewer D2',
      password: 'Reviewer-D2-Strong-Pass!',
      role: 'reviewer',
    });
    const d2Admin = await d2AuthSvc.createAdminUser({
      email: 'admin-d2@example.com',
      displayName: 'Admin D2',
      password: 'Admin-D2-Strong-Pass!',
      role: 'admin',
    });

    const d2Proxy = createProxyServer({
      autoConnectDb: false,
      authService: d2AuthSvc,
      auditLogService: d2AuditSvc,
      authRateLimitMax: 20,
      reviewRateLimitMax: 50,
    });

    const origFetchD2 = globalThis.fetch;
    globalThis.fetch = async (urlStr, init = {}) => {
      const parsed = new URL(String(urlStr), 'http://127.0.0.1');
      return new Promise((resolve) => {
        const req = init.body
          ? Readable.from([Buffer.from(String(init.body), 'utf8')])
          : Readable.from([]);
        req.method = init.method || 'GET';
        req.url = parsed.pathname + parsed.search;
        req.headers = Object.fromEntries(
          Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
        );
        req.socket = { remoteAddress: '127.0.0.1' };
        let code = 200;
        let hdrs = {};
        let body = '';
        const res = {
          writeHead(c, h = {}) {
            code = c;
            hdrs = h;
          },
          end(chunk) {
            if (chunk) body += chunk;
            resolve(new Response(body, { status: code, headers: hdrs }));
          },
        };
        d2Proxy.emit('request', req, res);
      });
    };

    try {
      // 1. Login validation & invalid credentials (401 redacted)
      let badEmailRejected = false;
      try {
        await loginAdmin({
          baseUrl: 'http://127.0.0.1:8787/api',
          credentials: { email: 'not-an-email', password: 'SomePassword123!' },
        });
      } catch (e) {
        badEmailRejected = e instanceof AdminAuthApiError && e.status === 400;
      }
      assert(badEmailRejected, 'Stage D2: invalid email must fail client validation', errors);

      let wrongPass401 = false;
      try {
        await loginAdmin({
          baseUrl: 'http://127.0.0.1:8787/api',
          credentials: { email: d2Viewer.email, password: 'Wrong-Password-D2!' },
        });
      } catch (e) {
        wrongPass401 =
          e instanceof AdminAuthApiError &&
          e.isUnauthorized &&
          !e.message.includes('Wrong-Password-D2!');
      }
      assert(wrongPass401, 'Stage D2: wrong password must throw redacted 401', errors);

      // 2. Successful logins for viewer, reviewer, admin & /me check
      const vLogin = await loginAdmin({
        baseUrl: 'http://127.0.0.1:8787/api',
        credentials: { email: d2Viewer.email, password: 'Viewer-D2-Strong-Pass!' },
      });
      const rLogin = await loginAdmin({
        baseUrl: 'http://127.0.0.1:8787/api',
        credentials: { email: d2Reviewer.email, password: 'Reviewer-D2-Strong-Pass!' },
      });
      const aLogin = await loginAdmin({
        baseUrl: 'http://127.0.0.1:8787/api',
        credentials: { email: d2Admin.email, password: 'Admin-D2-Strong-Pass!' },
      });
      assert(
        vLogin.user.role === 'viewer' &&
          rLogin.user.role === 'reviewer' &&
          aLogin.user.role === 'admin' &&
          typeof aLogin.token === 'string' &&
          aLogin.token.length >= 32,
        'Stage D2: login failed to return expected role/token payloads',
        errors
      );

      const meInfo = await fetchAdminSession({
        baseUrl: 'http://127.0.0.1:8787/api',
        token: rLogin.token,
      });
      assert(
        meInfo.user.email === d2Reviewer.email && meInfo.user.role === 'reviewer',
        'Stage D2: /me failed to return reviewer identity',
        errors
      );

      // 3. RBAC enforcement via frontend clients: viewer & reviewer blocked on audit-logs (403)
      let viewerAudit403 = false;
      try {
        await fetchAuditLogs({ baseUrl: 'http://127.0.0.1:8787/api', token: vLogin.token });
      } catch (e) {
        viewerAudit403 = e instanceof MetadataReviewApiError && e.status === 403;
      }
      let reviewerRevoke403 = false;
      try {
        await revokeAdminSessions({
          baseUrl: 'http://127.0.0.1:8787/api',
          token: rLogin.token,
          userId: d2Viewer.id,
        });
      } catch (e) {
        reviewerRevoke403 = e instanceof AdminAuthApiError && e.status === 403;
      }
      assert(viewerAudit403 && reviewerRevoke403, 'Stage D2: RBAC 403 checks failed', errors);

      const adminAudit = await fetchAuditLogs({
        baseUrl: 'http://127.0.0.1:8787/api',
        token: aLogin.token,
        limit: 20,
      });
      assert(adminAudit.items.length >= 3, 'Stage D2: admin failed to load audit logs', errors);

      // 4. Logout revokes session immediately
      const logoutRes = await logoutAdmin({
        baseUrl: 'http://127.0.0.1:8787/api',
        token: vLogin.token,
      });
      assert(logoutRes.loggedOut === true, 'Stage D2: logout must confirm revocation', errors);
      let viewerAfterLogout401 = false;
      try {
        await fetchAdminSession({ baseUrl: 'http://127.0.0.1:8787/api', token: vLogin.token });
      } catch (e) {
        viewerAfterLogout401 = e instanceof AdminAuthApiError && e.isUnauthorized;
      }
      assert(viewerAfterLogout401, 'Stage D2: token must fail with 401 after logout', errors);

      // 5. Admin revokes reviewer's sessions
      const revokedRes = await revokeAdminSessions({
        baseUrl: 'http://127.0.0.1:8787/api',
        token: aLogin.token,
        userId: d2Reviewer.id,
      });
      assert(revokedRes.revokedCount === 1, 'Stage D2: admin revoke count mismatch', errors);

      // 6. Session idle expiry returns SESSION_EXPIRED (401)
      d2ClockMs += 11 * 60 * 1000;
      let idleExpiredFlag = false;
      try {
        await fetchAdminSession({ baseUrl: 'http://127.0.0.1:8787/api', token: aLogin.token });
      } catch (e) {
        idleExpiredFlag = e instanceof AdminAuthApiError && e.isSessionExpired && e.status === 401;
      }
      assert(idleExpiredFlag, 'Stage D2: idle expiry must throw isSessionExpired=true 401', errors);

      // 7. Unconfigured auth backend (501) surfaced cleanly
      const unconfProxy = createProxyServer({ autoConnectDb: false });
      globalThis.fetch = async (urlStr, init = {}) => {
        const parsed = new URL(String(urlStr), 'http://127.0.0.1');
        return new Promise((resolve) => {
          const req = init.body ? Readable.from([Buffer.from(String(init.body), 'utf8')]) : Readable.from([]);
          req.method = init.method || 'GET';
          req.url = parsed.pathname + parsed.search;
          req.headers = Object.fromEntries(
            Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
          );
          req.socket = { remoteAddress: '127.0.0.1' };
          let code = 200;
          let hdrs = {};
          let body = '';
          unconfProxy.emit('request', req, {
            writeHead(c, h = {}) { code = c; hdrs = h; },
            end(chunk) { if (chunk) body += chunk; resolve(new Response(body, { status: code, headers: hdrs })); },
          });
        });
      };
      let gotAuth501 = false;
      try {
        await loginAdmin({
          baseUrl: 'http://127.0.0.1:8787/api',
          credentials: { email: 'a@example.com', password: 'Valid-Password-123!' },
        });
      } catch (e) {
        gotAuth501 = e instanceof AdminAuthApiError && e.isUnconfigured && e.status === 501;
      }
      assert(gotAuth501, 'Stage D2: unconfigured auth API must return 501', errors);
    } finally {
      globalThis.fetch = origFetchD2;
    }

    // 8. Static token-storage safety & role UI checks
    const authClientSrc = fs.readFileSync(
      path.join(projectRoot, 'src/services/adminAuthClient.ts'),
      'utf8'
    );
    const d2PageSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/MetadataReviewPage.tsx'),
      'utf8'
    );
    assert(
      !/localStorage\.|sessionStorage\.|document\.cookie|window\.location\.search/.test(
        authClientSrc + d2PageSrc
      ) &&
        !/CINECOMPARE_REVIEW_ADMIN_TOKEN|CINECOMPARE_AUTH_IP_HASH_SALT/.test(
          authClientSrc + d2PageSrc
        ) &&
        d2PageSrc.includes('type="email"') &&
        d2PageSrc.includes('type="password"') &&
        !d2PageSrc.includes('Reviewer Bearer Token') &&
        d2PageSrc.includes('canDecide') &&
        d2PageSrc.includes('isAdmin') &&
        d2PageSrc.includes('handleLogout'),
      'Stage D2: failed email/password login, role-control, or zero-storage static audit',
      errors
    );
    pass(
      'Stage D2 Admin Auth Frontend',
      'Login/401/501/RBAC-403/logout/revoke/idle-expiry, email+password UI & zero storage/secrets'
    );

    // --- PHASE 6E: Integration Readiness Fixes ---
    const formatMod = await vite.ssrLoadModule('/src/utils/format.ts');
    const pricingMod = await vite.ssrLoadModule('/src/utils/pricing.ts');
    const movieDiscMod = await vite.ssrLoadModule('/src/utils/movieDiscovery.ts');

    // 1. Nullable formatters (price, runtime, CBFC certification)
    assert(
      formatMod.formatInr(null) === 'Not provided' &&
        formatMod.formatInr(undefined) === 'Not provided' &&
        formatMod.formatInr(Number.NaN) === 'Not provided' &&
        formatMod.formatInr(250) === '₹250',
      'Phase 6E: formatInr must return "Not provided" for null/undefined/NaN',
      errors
    );
    assert(
      formatMod.formatRuntime(null) === 'Not provided' &&
        formatMod.formatRuntime(0) === 'Not provided' &&
        formatMod.formatRuntime(150) === '2h 30m',
      'Phase 6E: formatRuntime must return "Not provided" for null/<=0',
      errors
    );
    assert(
      formatMod.formatCertification(null) === 'Unverified' &&
        formatMod.formatCertification('U/A') === 'U/A' &&
        formatMod.formatCertification('UA 13+') === 'UA 13+',
      'Phase 6E: formatCertification must return "Unverified" for null and preserve exact CBFC labels',
      errors
    );
    pass('Phase 6E Null Formatters', 'formatInr, formatRuntime, formatCertification handle null honestly');

    // 2. resolveSlotPricing(): demo uses 18% GST, provider NEVER uses demo GST
    const demoResolved = pricingMod.resolveSlotPricing(
      { basePriceInr: 250, convenienceFeeInr: 30, taxesInr: 5, finalPayableInr: 285 },
      3,
      true
    );
    const demoExpected = pricingMod.calculateGroupDemoPricing(250, 30, 3);
    assert(
      demoResolved.isDemo === true &&
        demoResolved.completeness === 'full' &&
        demoResolved.perTicket.taxRatePercent === 18 &&
        demoResolved.finalPayableTotalInr === demoExpected.finalPayableTotalInr,
      'Phase 6E: demo resolveSlotPricing must match calculateGroupDemoPricing',
      errors
    );

    // Provider full pricing with non-18% tax (e.g., 12% or flat ₹10) must be preserved verbatim
    const provFull = pricingMod.resolveSlotPricing(
      {
        basePriceInr: 300,
        convenienceFeeInr: 50,
        taxesInr: 10,
        finalPayableInr: 360,
        pricingCompleteness: 'full',
      },
      2,
      false
    );
    assert(
      provFull.isDemo === false &&
        provFull.completeness === 'full' &&
        provFull.perTicket.taxRatePercent === null &&
        provFull.perTicket.taxesInr === 10 &&
        provFull.finalPayableTotalInr === 720,
      `Phase 6E: provider full pricing modified by demo GST: ${JSON.stringify(provFull)}`,
      errors
    );

    // Provider base_only & none pricing must keep missing fee/tax/final strictly null
    const provBaseOnly = pricingMod.resolveSlotPricing(
      {
        basePriceInr: 280,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        pricingCompleteness: 'base_only',
      },
      4,
      false
    );
    const provNone = pricingMod.resolveSlotPricing(
      {
        basePriceInr: null,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        pricingCompleteness: 'none',
      },
      2,
      false
    );
    assert(
      provBaseOnly.completeness === 'base_only' &&
        provBaseOnly.baseTotalInr === 1120 &&
        provBaseOnly.convenienceFeeTotalInr === null &&
        provBaseOnly.taxesTotalInr === null &&
        provBaseOnly.finalPayableTotalInr === null &&
        provNone.completeness === 'none' &&
        provNone.baseTotalInr === null &&
        provNone.finalPayableTotalInr === null,
      'Phase 6E: provider base_only/none pricing must never fabricate zero or demo GST',
      errors
    );
    pass('Phase 6E Pricing Isolation', 'Demo 18% GST preserved; provider full/base_only/none untouched');

    // 3. compareShare preserves provider 3D, sold_out, unknown, null prices & HTTPS-only bookingUrl
    const provPersisted = share.sanitizePersistedCompareState({
      ticketCount: 2,
      items: [
        {
          key: 'prov-1:slot-3d',
          movieId: 'm1',
          movieTitle: 'Provider 3D Film',
          moviePosterUrl: null,
          movieSlug: 'provider-3d-film',
          language: 'Hindi',
          cinemaId: 'pc1',
          cinemaName: 'Partner Cinema',
          cinemaArea: 'Bandra',
          cityId: 'mumbai',
          distanceKm: 2.5,
          dateKey: todayKey,
          isDemo: false,
          sourceMeta: {
            isDemo: false,
            providerName: 'partner-x',
            fetchedAt: '2026-12-28T10:00:00.000Z',
            isStale: true,
            attributionText: 'Data by Partner X',
            attributionUrl: 'https://partner-x.example/',
          },
          slot: {
            id: 'slot-3d',
            time: '07:00 PM',
            period: 'Evening',
            format: '3D',
            seatTier: 'Prime',
            basePriceInr: 320,
            convenienceFeeInr: null,
            taxesInr: null,
            finalPayableInr: null,
            pricingCompleteness: 'base_only',
            availability: 'sold_out',
            seatsNote: '',
            bookingUrl: 'javascript:alert(1)',
          },
        },
        {
          key: 'prov-2:slot-none',
          movieId: 'm1',
          movieTitle: 'Provider Unknown Film',
          moviePosterUrl: null,
          movieSlug: 'provider-unknown-film',
          language: 'Hindi',
          cinemaId: 'pc2',
          cinemaName: 'Partner Cinema 2',
          cinemaArea: 'Andheri',
          cityId: 'mumbai',
          distanceKm: 4.1,
          dateKey: todayKey,
          isDemo: false,
          slot: {
            id: 'slot-none',
            time: '09:00 PM',
            period: 'Night',
            format: '3D IMAX',
            seatTier: 'Executive',
            basePriceInr: null,
            convenienceFeeInr: null,
            taxesInr: null,
            finalPayableInr: null,
            pricingCompleteness: 'none',
            availability: 'unknown',
            seatsNote: '',
            bookingUrl: 'https://partner-x.example/book/123',
          },
        },
      ],
    });
    assert(
      provPersisted.droppedCount === 0 &&
        provPersisted.state.items.length === 2 &&
        provPersisted.state.items[0].isDemo === false &&
        provPersisted.state.items[0].slot.format === '3D' &&
        provPersisted.state.items[0].slot.availability === 'sold_out' &&
        provPersisted.state.items[0].slot.taxesInr === null &&
        provPersisted.state.items[0].slot.bookingUrl === null &&
        provPersisted.state.items[0].sourceMeta?.isStale === true &&
        provPersisted.state.items[1].slot.format === '3D IMAX' &&
        provPersisted.state.items[1].slot.availability === 'unknown' &&
        provPersisted.state.items[1].slot.basePriceInr === null &&
        provPersisted.state.items[1].slot.bookingUrl === 'https://partner-x.example/book/123',
      `Phase 6E: compareShare failed to preserve provider fields safely: ${JSON.stringify(provPersisted)}`,
      errors
    );
    pass('Phase 6E CompareShare Provider Safety', '3D/3D IMAX, sold_out/unknown, nullable prices, stale meta & HTTPS-only bookingUrl preserved');

    // 4. Discovery, GroupFeeCalculator & MovieSort handle null prices / non-demo / null runtime safely
    const mockProvMovie = {
      ...DEMO_MOVIES[0],
      id: 'prov-m1',
      slug: 'prov-m1',
      durationMinutes: null,
      certification: null,
      isDemo: false,
      availableCityIds: ['mumbai'],
    };
    const mockProvCinema = {
      ...DEMO_CINEMAS[0],
      id: 'prov-c1',
      cityId: 'mumbai',
      rating: null,
      startingTotalInr: null,
      avgConvenienceFeeInr: null,
      screenCount: null,
      isDemo: false,
    };
    const mockProvEntry = {
      key: 'prov-offer:slot-1',
      movie: mockProvMovie,
      cinema: mockProvCinema,
      cityId: 'mumbai',
      cityName: 'Mumbai',
      dateKey: todayKey,
      dateLabel: 'Today',
      language: mockProvMovie.primaryLanguage,
      slot: {
        id: 'slot-1',
        time: '07:00 PM',
        period: 'Evening',
        format: '3D',
        seatTier: 'Classic',
        basePriceInr: 300,
        convenienceFeeInr: null,
        taxesInr: null,
        finalPayableInr: null,
        pricingCompleteness: 'base_only',
        availability: 'unknown',
        seatsNote: '',
      },
      sourceMeta: {
        isDemo: false,
        providerName: 'partner-x',
        fetchedAt: '2026-12-28T10:00:00.000Z',
        isStale: false,
      },
    };
    const discItems = cd.buildCinemaDiscoveryItems({
      cinemas: [mockProvCinema],
      cityName: 'Mumbai',
      cityId: 'mumbai',
      movies: [mockProvMovie],
      showtimesByCinema: { 'prov-c1': [mockProvEntry] },
      filters: cd.createDefaultCinemaFilters(todayKey),
    });
    assert(
      discItems.length === 1 && discItems[0].lowestFinalPriceInr === null,
      `Phase 6E: buildCinemaDiscoveryItems must return null when all prices are null, got ${discItems[0]?.lowestFinalPriceInr}`,
      errors
    );
    const calcSkip = calc.computeGroupFeeComparison({
      showtimesByCinema: { 'prov-c1': [mockProvEntry] },
      movieId: 'prov-m1',
      period: 'Evening',
      quantity: 3,
    });
    assert(
      calcSkip.status === 'empty' && calcSkip.optionCount === 0,
      'Phase 6E: groupFeeCalculator must exclude non-demo/null-price provider slots',
      errors
    );
    const runtimeSorted = movieDiscMod.filterAndSortMovies(
      [mockProvMovie, { ...DEMO_MOVIES[1], durationMinutes: 120 }],
      { ...movieDiscMod.DEFAULT_MOVIE_FILTERS, sortBy: 'runtime_asc' }
    );
    assert(
      runtimeSorted[0].durationMinutes === 120 && runtimeSorted[1].durationMinutes === null,
      'Phase 6E: runtime_asc sort must place null durationMinutes after known runtimes',
      errors
    );
    pass('Phase 6E Null-Safe Discovery & Sort', 'Cinema discovery, GroupFeeCalculator & runtime_asc handle null/provider rows cleanly');

    // 5. Static UI attribution, freshness, pricing & safe-link checks
    const p6eShowtimeCardSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/cinema/ShowtimeCard.tsx'),
      'utf8'
    );
    const p6eDrawerSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/compare/DemoSummaryDrawer.tsx'),
      'utf8'
    );
    const p6eComparePageSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/ComparePage.tsx'),
      'utf8'
    );
    const p6eAvailBadgeSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/compare/AvailabilityBadge.tsx'),
      'utf8'
    );
    const p6eMovieDetailSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/MovieDetailPage.tsx'),
      'utf8'
    );
    const p6eCinemaDetailSrc = fs.readFileSync(
      path.join(projectRoot, 'src/pages/CinemaDetailPage.tsx'),
      'utf8'
    );
    const p6eCinemaCardSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/cinema/CinemaCard.tsx'),
      'utf8'
    );
    assert(
      p6eAvailBadgeSrc.includes('sold_out') &&
        p6eAvailBadgeSrc.includes('unknown') &&
        p6eShowtimeCardSrc.includes('SourceAttribution') &&
        p6eShowtimeCardSrc.includes('Stale data') &&
        p6eShowtimeCardSrc.includes('rel="noopener noreferrer"') &&
        p6eDrawerSrc.includes('resolveSlotPricing') &&
        p6eDrawerSrc.includes('SourceAttribution') &&
        p6eDrawerSrc.includes('rel="noopener noreferrer"') &&
        p6eComparePageSrc.includes('resolveSlotPricing') &&
        p6eComparePageSrc.includes('SourceAttribution') &&
        p6eMovieDetailSrc.includes('SourceAttribution') &&
        p6eCinemaDetailSrc.includes('SourceAttribution') &&
        p6eCinemaCardSrc.includes('SourceAttribution') &&
        !p6eDrawerSrc.includes('calculateGroupDemoPricing') &&
        !p6eComparePageSrc.includes('calculateGroupDemoPricing'),
      'Phase 6E: UI components missing SourceAttribution, stale badge, sold_out/unknown, resolveSlotPricing, or safe rel link',
      errors
    );
    pass('Phase 6E UI Attribution & Honesty', 'SourceAttribution, freshness, resolveSlotPricing, sold_out/unknown & HTTPS rel guards verified');

    // 6. Review-correction checks: authoritative pricingDetails, fail-safe isDemo,
    // sanitizeHttpsUrl, formatDistanceKm, formatFetchedAt & provider share hydration
    const sourceMod = await vite.ssrLoadModule('/src/utils/source.ts');
    assert(
      sourceMod.sanitizeHttpsUrl('https://partner.example/book?id=1') ===
        'https://partner.example/book?id=1' &&
        sourceMod.sanitizeHttpsUrl('https://') === null &&
        sourceMod.sanitizeHttpsUrl('https:// bad url') === null &&
        sourceMod.sanitizeHttpsUrl('http://partner.example/') === null &&
        sourceMod.sanitizeHttpsUrl('javascript:alert(1)') === null,
      'Phase 6E: sanitizeHttpsUrl must strictly validate HTTPS URLs with hostname',
      errors
    );
    assert(
      formatMod.formatDistanceKm(Number.NaN) === null &&
        formatMod.formatDistanceKm(-1) === null &&
        formatMod.formatDistanceKm(null) === null &&
        formatMod.formatDistanceKm(2.54) === '2.5 km',
      'Phase 6E: formatDistanceKm must guard NaN/negative/null',
      errors
    );
    const fetchedLabel = sourceMod.formatFetchedAt('2026-12-28T10:00:00.000Z');
    assert(
      typeof fetchedLabel === 'string' &&
        fetchedLabel.includes('IST') &&
        sourceMod.formatFetchedAt('not-a-date') === null &&
        sourceMod.formatFetchedAt(null) === null,
      'Phase 6E: formatFetchedAt must format valid ISO in IST and reject invalid inputs',
      errors
    );

    // Authoritative pricingDetails: explicit nulls override stale top-level numbers
    const authPricing = pricingMod.resolveSlotPricing(
      {
        basePriceInr: 300,
        convenienceFeeInr: 40,
        taxesInr: 7,
        finalPayableInr: 347,
        pricingCompleteness: 'base_only',
        pricingDetails: {
          completeness: 'base_only',
          currency: 'INR',
          basePriceInr: 300,
          convenienceFeeInr: null,
          taxesInr: null,
          finalPayableInr: null,
          feeSourceNote: 'Verified at partner',
        },
      },
      2,
      false
    );
    assert(
      authPricing.completeness === 'base_only' &&
        authPricing.baseTotalInr === 600 &&
        authPricing.convenienceFeeTotalInr === null &&
        authPricing.taxesTotalInr === null &&
        authPricing.finalPayableTotalInr === null,
      'Phase 6E: pricingDetails explicit nulls must override stale top-level slot fields',
      errors
    );

    // Fail-safe isDemo: untagged records default to false (never apply demo GST)
    assert(
      sourceMod.resolveIsDemo({}) === false &&
        sourceMod.resolveIsDemo({ slot: { providerName: 'partner-x' } }) === false &&
        sourceMod.resolveIsDemo({ isDemo: true }) === true &&
        sourceMod.resolveIsDemo({ isDemo: true, sourceMeta: { isDemo: false } }) === false,
      'Phase 6E: resolveIsDemo must fail safe to false when metadata is missing/ambiguous',
      errors
    );
    const untaggedProvPersisted = share.sanitizeComparisonItem({
      key: 'untagged-prov:slot-1',
      movieId: 'm1',
      movieTitle: 'Untagged Provider Film',
      moviePosterUrl: null,
      movieSlug: 'untagged-provider-film',
      language: 'Hindi',
      cinemaId: 'c1',
      cinemaName: 'Partner Cinema',
      cinemaArea: 'Saket',
      cityId: 'delhi',
      distanceKm: 3.0,
      dateKey: todayKey,
      slot: {
        id: 'slot-1',
        time: '06:00 PM',
        period: 'Evening',
        format: '3D',
        seatTier: 'Classic',
        providerName: 'partner-x',
        basePriceInr: 250,
        convenienceFeeInr: 30,
        taxesInr: 2,
        finalPayableInr: 282,
        pricingCompleteness: 'full',
        availability: 'available',
        seatsNote: '',
      },
    });
    assert(
      untaggedProvPersisted !== null &&
        untaggedProvPersisted.isDemo === false &&
        untaggedProvPersisted.slot.taxesInr === 2 &&
        untaggedProvPersisted.slot.finalPayableInr === 282,
      'Phase 6E: untagged record with providerName must NOT be coerced to demo GST',
      errors
    );

    // Provider hydration test: 3D, sold_out, base_only, HTTPS & unsafe bookingUrl
    const mockProviderAdapter = {
      getMovies: async () => [
        {
          ...DEMO_MOVIES[0],
          id: 'prov-hyd-m1',
          slug: 'prov-hyd-m1',
          languages: ['Hindi'],
          primaryLanguage: 'Hindi',
          releaseStatus: 'now_showing',
          isDemo: false,
          durationMinutes: null,
          certification: null,
        },
      ],
      getShowtimeOffers: async () => [
        {
          id: 'partner-x-offer-1',
          movieId: 'prov-hyd-m1',
          cinemaId: 'prov-hyd-c1',
          cityId: 'mumbai',
          dateKey: todayKey,
          language: 'Hindi',
          cinemaName: 'Partner Multiplex',
          cinemaArea: 'Andheri',
          distanceKm: 4.2,
          isDemo: false,
          lowestFinalInr: null,
          providerName: 'partner-x',
          pricingCompleteness: 'base_only',
          sourceMeta: {
            isDemo: false,
            providerName: 'partner-x',
            fetchedAt: '2026-12-28T10:00:00.000Z',
            isStale: false,
            attributionText: 'Data by Partner X',
            attributionUrl: 'https://partner-x.example/',
          },
          showtimes: [
            {
              id: 'slot-3d-soldout',
              time: '08:00 PM',
              period: 'Evening',
              format: '3D',
              rawFormat: 'Dolby Atmos 3D',
              seatTier: 'Prime',
              basePriceInr: 310,
              convenienceFeeInr: null,
              taxesInr: null,
              finalPayableInr: null,
              pricingCompleteness: 'base_only',
              pricingDetails: {
                completeness: 'base_only',
                currency: 'INR',
                basePriceInr: 310,
                convenienceFeeInr: null,
                taxesInr: null,
                finalPayableInr: null,
                feeSourceNote: 'Fees verified at booking partner',
              },
              availability: 'sold_out',
              seatsNote: '',
              bookingUrl: 'https://partner-x.example/book/3d',
            },
            {
              id: 'slot-bad-url',
              time: '10:30 PM',
              period: 'Night',
              format: '3D',
              seatTier: 'Classic',
              basePriceInr: 250,
              convenienceFeeInr: null,
              taxesInr: null,
              finalPayableInr: null,
              pricingCompleteness: 'base_only',
              availability: 'unknown',
              seatsNote: '',
              bookingUrl: 'javascript:alert(1)',
            },
          ],
        },
      ],
    };
    const provHydration = await share.hydrateSharedComparisonItems(
      [
        {
          cityId: 'mumbai',
          movieId: 'prov-hyd-m1',
          cinemaId: 'prov-hyd-c1',
          dateKey: todayKey,
          language: 'Hindi',
          slotId: 'slot-3d-soldout',
        },
        {
          cityId: 'mumbai',
          movieId: 'prov-hyd-m1',
          cinemaId: 'prov-hyd-c1',
          dateKey: todayKey,
          language: 'Hindi',
          slotId: 'slot-bad-url',
        },
      ],
      mockProviderAdapter
    );
    assert(
      provHydration.items.length === 2 &&
        provHydration.skippedCount === 0 &&
        provHydration.items[0].isDemo === false &&
        provHydration.items[0].slot.format === '3D' &&
        provHydration.items[0].slot.availability === 'sold_out' &&
        provHydration.items[0].slot.basePriceInr === 310 &&
        provHydration.items[0].slot.convenienceFeeInr === null &&
        provHydration.items[0].slot.taxesInr === null &&
        provHydration.items[0].slot.finalPayableInr === null &&
        provHydration.items[0].slot.pricingCompleteness === 'base_only' &&
        provHydration.items[0].slot.bookingUrl === 'https://partner-x.example/book/3d' &&
        provHydration.items[1].slot.availability === 'unknown' &&
        provHydration.items[1].slot.bookingUrl === null,
      `Phase 6E: provider share hydration failed: ${JSON.stringify(provHydration)}`,
      errors
    );

    const p6eSourceAttrSrc = fs.readFileSync(
      path.join(projectRoot, 'src/components/ui/SourceAttribution.tsx'),
      'utf8'
    );
    assert(
      p6eComparePageSrc.includes('MIXED SOURCES') &&
        p6eComparePageSrc.includes('PROVIDER DATA') &&
        p6eDrawerSrc.includes('Read-only provider price inspection') &&
        p6eMovieDetailSrc.includes('if (!activeSlot) return null') &&
        p6eSourceAttrSrc.includes('formatFetchedAt') &&
        p6eSourceAttrSrc.includes('sanitizeHttpsUrl'),
      'Phase 6E: review corrections missing mixed/provider banners, empty-slot guard, or freshness/URL helper',
      errors
    );
    pass(
      'Phase 6E Review Corrections',
      'Authoritative pricingDetails, fail-safe isDemo, strict HTTPS URL, IST freshness, empty-slot guard & provider hydration (3D/sold_out/base_only)'
    );

    console.log('--- CINECOMPARE AUTOMATED TEST REPORT ---');
    for (const r of results) {
      console.log(`PASS  ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
    }
    console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
    if (errors.length > 0) {
      console.error('FAILURES:', errors);
      process.exitCode = 1;
    }
  } finally {
    await vite.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
