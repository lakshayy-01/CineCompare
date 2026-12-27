import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';
import { createTmdbMovieMatchReview } from '../server/providers/tmdb/matching.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const TEST_ADMIN_TOKEN = 'internal_prototype_review_token_1234567890';
const PROVIDER_UUID = '11111111-2222-4333-8444-555555555555';
const DEMO_UUID = '99999999-2222-4333-8444-555555555555';

function callProxy(proxy, { method = 'GET', url = '/', headers = {}, body = null, remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
    );
    req.socket = { remoteAddress };
    req.destroyed = false;
    req.destroy = () => {
      req.destroyed = true;
    };

    let statusCode = 200;
    let resHeaders = {};
    let resBody = '';
    const res = {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(chunk) {
        if (chunk) resBody += chunk;
        resolve({ statusCode, headers: resHeaders, body: resBody });
      },
    };

    proxy.emit('request', req, res);

    if (body !== null) {
      queueMicrotask(() => {
        if (Array.isArray(body)) {
          for (const chunk of body) {
            if (req.destroyed) break;
            req.emit('data', chunk);
          }
        } else {
          req.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'));
        }
        if (!req.destroyed) req.emit('end');
      });
    } else if (method === 'POST') {
      queueMicrotask(() => {
        if (!req.destroyed) req.emit('end');
      });
    }
  });
}

function makeFakePool({ movies = [], metadataRows = [], throwOnQuery = null } = {}) {
  const queries = [];
  let released = 0;

  const runQuery = async (sql, params = []) => {
    const text = String(sql);
    queries.push({ text, params });
    if (throwOnQuery && throwOnQuery.test(text)) {
      throw new Error(`FATAL postgres://admin:${TEST_ADMIN_TOKEN}@db.internal:5432/secret SQL syntax error`);
    }

    if (/SELECT metadata\.provider_name/i.test(text)) {
      return { rows: metadataRows };
    }
    if (/FROM movies[\s\S]*ILIKE/i.test(text)) {
      const q = String(params[0] ?? '').replace(/^%|%$/g, '').replace(/\\([%_\\])/g, '$1').toLowerCase();
      return {
        rows: movies.filter(
          (m) =>
            m.data_source === 'provider' &&
            m.is_demo === false &&
            (m.title.toLowerCase().includes(q) || m.slug.toLowerCase().includes(q) || m.movie_key.toLowerCase().includes(q))
        ),
      };
    }
    if (/SELECT id, movie_key, slug, title/i.test(text) && /FROM movies/i.test(text)) {
      return { rows: movies.filter((m) => m.data_source === 'provider' && m.is_demo === false) };
    }
    if (/FROM provider_movie_match_reviews AS review/i.test(text)) {
      const statusFilter = text.includes('WHERE review.review_status = $1') ? params[0] : 'all';
      const rows = [
        {
          provider_name: 'tmdb',
          external_id: '501',
          canonical_movie_id: PROVIDER_UUID,
          review_status: 'approved',
          review_note: 'Confirmed match',
          reviewed_at: '2026-12-27T12:00:00.000Z',
          metadata_title: 'Test Provider Film',
          canonical_title: 'Test Provider Film',
        },
        {
          provider_name: 'tmdb',
          external_id: '502',
          canonical_movie_id: null,
          review_status: 'rejected',
          review_note: 'Wrong film',
          reviewed_at: '2026-12-27T11:00:00.000Z',
          metadata_title: 'Other Film',
          canonical_title: null,
        },
      ];
      return {
        rows: statusFilter === 'all' ? rows : rows.filter((r) => r.review_status === statusFilter),
      };
    }
    if (/SELECT provider_name, external_id[\s\S]*FROM provider_movie_metadata/i.test(text)) {
      const hit = metadataRows.find((r) => r.provider_name === params[0] && r.external_id === params[1]);
      return { rows: hit ? [hit] : [] };
    }
    if (/SELECT id FROM movies/i.test(text)) {
      const hit = movies.find(
        (m) => m.id === params[0] && m.data_source === 'provider' && m.is_demo === false
      );
      return { rows: hit ? [{ id: hit.id }] : [] };
    }
    if (/INSERT INTO provider_movie_match_reviews/i.test(text)) {
      return {
        rows: [
          {
            provider_name: params[0],
            external_id: params[1],
            canonical_movie_id: params[2],
            review_status: params[3],
            review_note: params[4],
            reviewed_at: '2026-12-27T12:05:00.000Z',
          },
        ],
      };
    }
    return { rows: [] };
  };

  return {
    queries,
    getReleased: () => released,
    pool: {
      query: runQuery,
      async connect() {
        return {
          query: runQuery,
          release() {
            released += 1;
          },
        };
      },
    },
  };
}

async function main() {
  const results = [];
  const authHeaders = { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` };
  const jsonAuthHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

  const sampleMovies = [
    {
      id: PROVIDER_UUID,
      movie_key: 'tmdb-501',
      slug: 'test-provider-film',
      title: 'Test Provider Film',
      data_source: 'provider',
      is_demo: false,
    },
    {
      id: DEMO_UUID,
      movie_key: 'kaveri-gold',
      slug: 'kaveri-gold',
      title: 'Kaveri Gold (Demo)',
      data_source: 'demo',
      is_demo: true,
    },
  ];
  const sampleMetadata = [
    {
      provider_name: 'tmdb',
      external_id: '501',
      title: 'Test Provider Film',
      release_date: '2026-12-01',
      original_language: 'hi',
    },
  ];

  // 1. Disabled by default (501) when CINECOMPARE_REVIEW_ADMIN_TOKEN is unset; health reports false
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: '',
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    const health = await callProxy(proxy, { method: 'GET', url: '/api/health' });
    assert.equal(JSON.parse(health.body).reviewApiConfigured, false);
    const pending = await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/pending' });
    assert.equal(pending.statusCode, 501);
    assert.equal(JSON.parse(pending.body).error, 'REVIEW_API_DISABLED');
    results.push('Fail-closed 501 when CINECOMPARE_REVIEW_ADMIN_TOKEN is unset');
  }

  // 2. Missing / wrong / malformed bearer token -> 401 with WWW-Authenticate and no token echo
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    const rMissing = await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/pending' });
    const rWrong = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: { Authorization: 'Bearer wrong_token_value' },
    });
    const rScheme = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: { Authorization: `Basic ${TEST_ADMIN_TOKEN}` },
    });
    for (const r of [rMissing, rWrong, rScheme]) {
      assert.equal(r.statusCode, 401);
      assert.equal(r.headers['WWW-Authenticate'], 'Bearer');
      assert.equal(r.body.includes(TEST_ADMIN_TOKEN), false);
    }
    assert.equal(db.queries.length, 0, 'Unauthenticated requests must never touch the database');
    results.push('Authentication rejects missing/wrong/non-Bearer tokens without hitting DB');
  }

  // 3. Authenticated but no DB configured -> 501 REVIEW_DATABASE_NOT_CONFIGURED
  {
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
    });
    const res = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: authHeaders,
    });
    assert.equal(res.statusCode, 501);
    assert.equal(JSON.parse(res.body).error, 'REVIEW_DATABASE_NOT_CONFIGURED');
    results.push('Authenticated request without DB returns 501 honestly');
  }

  // 4. Method enforcement & CORS preflight preservation
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    assert.equal(
      (await callProxy(proxy, { method: 'POST', url: '/api/movies', headers: jsonAuthHeaders })).statusCode,
      405
    );
    assert.equal(
      (await callProxy(proxy, { method: 'POST', url: '/api/review/tmdb/pending', headers: jsonAuthHeaders })).statusCode,
      405
    );
    assert.equal(
      (await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/decision', headers: authHeaders })).statusCode,
      405
    );
    const optDecision = await callProxy(proxy, { method: 'OPTIONS', url: '/api/review/tmdb/decision' });
    assert.equal(optDecision.statusCode, 204);
    assert.equal(optDecision.headers['Access-Control-Allow-Methods'], 'POST, OPTIONS');
    assert.match(optDecision.headers['Access-Control-Allow-Headers'], /Authorization/);
    const optMovies = await callProxy(proxy, { method: 'OPTIONS', url: '/api/movies' });
    assert.equal(optMovies.headers['Access-Control-Allow-Methods'], 'GET, OPTIONS');
    assert.equal(optMovies.headers['Access-Control-Allow-Headers'], 'Content-Type, Accept');
    assert.equal(
      (await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/unknown', headers: authHeaders })).statusCode,
      404
    );
    results.push('Strict HTTP method enforcement & scoped CORS preflight');
  }

  // 5. Pending, provider-only canonical search (LIKE escaping), and review history
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    const pendingRes = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending?limit=10',
      headers: authHeaders,
    });
    assert.equal(pendingRes.statusCode, 200);
    assert.equal(JSON.parse(pendingRes.body).items.length, 1);

    const canonicalRes = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/canonical-movies?q=kaveri&limit=10',
      headers: authHeaders,
    });
    assert.equal(canonicalRes.statusCode, 200);
    assert.equal(JSON.parse(canonicalRes.body).items.length, 0, 'Demo movies must never appear as canonical targets');

    const wildcardRes = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/canonical-movies?q=100%25_test',
      headers: authHeaders,
    });
    assert.equal(wildcardRes.statusCode, 200);
    const ilikeQueries = db.queries.filter((q) => /ILIKE/i.test(q.text));
    const wildcardQuery = ilikeQueries[ilikeQueries.length - 1];
    assert.equal(wildcardQuery.params[0], '%100\\%\\_test%');

    const historyAll = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/history',
      headers: authHeaders,
    });
    const historyApproved = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/history?status=approved&limit=5',
      headers: authHeaders,
    });
    assert.equal(JSON.parse(historyAll.body).items.length, 2);
    assert.equal(JSON.parse(historyApproved.body).items.length, 1);
    assert.equal(
      (await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/history?status=bad', headers: authHeaders })).statusCode,
      400
    );
    assert.equal(
      (await callProxy(proxy, { method: 'GET', url: '/api/review/tmdb/pending?limit=999', headers: authHeaders })).statusCode,
      400
    );
    assert.equal(
      (await callProxy(proxy, { method: 'GET', url: `/api/review/tmdb/canonical-movies?q=${'a'.repeat(101)}`, headers: authHeaders })).statusCode,
      400
    );
    results.push('Pending, provider-only canonical search (wildcard-escaped) & history');
  }

  // 6. POST decision validation, body-size cap (413), content-type (415), demo rejection (422), zero canonical mutations
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });

    // 415 wrong content type
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/review/tmdb/decision',
          headers: { ...authHeaders, 'Content-Type': 'text/plain' },
          body: '{}',
        })
      ).statusCode,
      415
    );

    // 413 oversized body (>16KB)
    const oversized = JSON.stringify({
      externalId: '501',
      decision: 'reject',
      reviewNote: 'x'.repeat(17 * 1024),
    });
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/review/tmdb/decision',
          headers: jsonAuthHeaders,
          body: oversized,
        })
      ).statusCode,
      413
    );

    // 400 invalid JSON & unexpected field smuggling
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/review/tmdb/decision',
          headers: jsonAuthHeaders,
          body: '{bad json',
        })
      ).statusCode,
      400
    );
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/review/tmdb/decision',
          headers: jsonAuthHeaders,
          body: JSON.stringify({
            externalId: '501',
            decision: 'approve',
            canonicalMovieId: PROVIDER_UUID,
            dataSource: 'demo',
          }),
        })
      ).statusCode,
      400
    );

    // 400 non-UUID, reject with canonicalMovieId, reviewNote > 500 chars
    for (const payload of [
      { externalId: 'abc', decision: 'reject' },
      { externalId: '501', decision: 'approve', canonicalMovieId: 'not-a-uuid' },
      { externalId: '501', decision: 'reject', canonicalMovieId: PROVIDER_UUID },
      { externalId: '501', decision: 'reject', reviewNote: 'n'.repeat(501) },
    ]) {
      const r = await callProxy(proxy, {
        method: 'POST',
        url: '/api/review/tmdb/decision',
        headers: jsonAuthHeaders,
        body: JSON.stringify(payload),
      });
      assert.equal(r.statusCode, 400, `Expected 400 for ${JSON.stringify(payload)}`);
    }

    // 422 demo movie target rejected
    const demoReject = await callProxy(proxy, {
      method: 'POST',
      url: '/api/review/tmdb/decision',
      headers: jsonAuthHeaders,
      body: JSON.stringify({
        externalId: '501',
        decision: 'approve',
        canonicalMovieId: DEMO_UUID,
      }),
    });
    assert.equal(demoReject.statusCode, 422);
    assert.equal(JSON.parse(demoReject.body).error, 'INVALID_CANONICAL_TARGET');

    // 404 unknown metadata
    const missingMeta = await callProxy(proxy, {
      method: 'POST',
      url: '/api/review/tmdb/decision',
      headers: jsonAuthHeaders,
      body: JSON.stringify({ externalId: '999999', decision: 'reject' }),
    });
    assert.equal(missingMeta.statusCode, 404);

    // 200 valid approve & zero canonical mutations
    const okApprove = await callProxy(proxy, {
      method: 'POST',
      url: '/api/review/tmdb/decision',
      headers: jsonAuthHeaders,
      body: JSON.stringify({
        externalId: '501',
        decision: 'approve',
        canonicalMovieId: PROVIDER_UUID,
        reviewNote: 'Verified manually.',
      }),
    });
    assert.equal(okApprove.statusCode, 200);
    const approveBody = JSON.parse(okApprove.body);
    assert.equal(approveBody.review.review_status, 'approved');
    assert.equal(approveBody.mutatesCanonicalMovies, false);
    assert.equal(
      db.queries.some((q) =>
        /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(movies|showtimes|cinemas|provider_movie_metadata)\b/i.test(
          q.text
        )
      ),
      false,
      'Review decisions must never mutate movies, showtimes, cinemas, or provider_movie_metadata'
    );
    results.push('Decision validation, 415/413/400/422/404 guards & zero canonical writes');
  }

  // 7. Dedicated review API rate limiting (429) including on failed auth attempts
  {
    const db = makeFakePool({ movies: sampleMovies, metadataRows: sampleMetadata });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      reviewRateLimitMax: 2,
      rateLimitMax: 100,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    const r1 = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: { Authorization: 'Bearer bad1' },
    });
    const r2 = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: { Authorization: 'Bearer bad2' },
    });
    const r3 = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: authHeaders,
    });
    assert.equal(r1.statusCode, 401);
    assert.equal(r2.statusCode, 401);
    assert.equal(r3.statusCode, 429);
    assert.equal(r3.headers['X-RateLimit-Limit'], '2');
    assert.ok(Number(r3.headers['Retry-After']) >= 1);
    results.push('Review API rate limiting caps repeated requests including 401 attempts');
  }

  // 8. Database error redaction (no token, DSN, or SQL leak)
  {
    const db = makeFakePool({ throwOnQuery: /SELECT metadata\.provider_name/i });
    const proxy = createProxyServer({
      autoConnectDb: false,
      reviewAdminToken: TEST_ADMIN_TOKEN,
      matchingService: createTmdbMovieMatchReview({ pool: db.pool }),
    });
    const res = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/pending',
      headers: authHeaders,
    });
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.includes(TEST_ADMIN_TOKEN), false);
    assert.equal(res.body.includes('postgres://'), false);
    assert.equal(res.body.includes('db.internal'), false);
    assert.equal(res.body.includes('SQL syntax'), false);
    assert.equal(JSON.parse(res.body).message, 'Review request failed.');
    results.push('DB error redaction hides DSN, token & internal SQL details');
  }

  // 9. Frontend bundle secret hygiene: zero CINECOMPARE_REVIEW_ADMIN_TOKEN in src/
  {
    const srcDir = path.join(projectRoot, 'src');
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
      });
    for (const file of walk(srcDir)) {
      const content = fs.readFileSync(file, 'utf8');
      assert(
        !content.includes('CINECOMPARE_REVIEW_ADMIN_TOKEN') &&
          !content.includes('CINECOMPARE_REVIEW_RATE_LIMIT_MAX'),
        `Review admin secret leaked into frontend file ${file}`
      );
    }
    results.push('Frontend hygiene: zero review admin env references in src/');
  }

  console.log('--- CINECOMPARE TMDB REVIEW API TEST REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, 0 failed`);
}

main().catch((err) => {
  console.error('FAIL  tmdb-review-api-check:', err);
  process.exit(1);
});
