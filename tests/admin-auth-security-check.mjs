import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAuditLogService, sanitizeAuditValue } from '../server/auth/auditLog.mjs';
import { parseCreateAdminArgs } from '../server/auth/createAdminUser.mjs';
import {
  generateSessionToken,
  hashClientIp,
  hashOpaqueToken,
  hashPassword,
  verifyPassword,
} from '../server/auth/passwords.mjs';
import { createAdminAuthService } from '../server/auth/sessionService.mjs';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';
import { shouldUseSsl } from '../server/db/client.mjs';
import { createTmdbMovieMatchReview } from '../server/providers/tmdb/matching.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const PROVIDER_UUID = '11111111-2222-4333-8444-555555555555';
const DEMO_UUID = '99999999-2222-4333-8444-555555555555';

function makeInMemoryAuthStore() {
  let seq = 1;
  const users = new Map(); // id -> row
  const usersByEmail = new Map(); // email -> row
  const sessions = new Map(); // token_hash -> row
  const auditLogs = [];
  const reviews = new Map(); // `${provider}|${externalId}` -> row
  const metadata = new Map([
    [
      'tmdb|701',
      { provider_name: 'tmdb', external_id: '701', title: 'External Test Film' },
    ],
  ]);
  const movies = new Map([
    [
      PROVIDER_UUID,
      { id: PROVIDER_UUID, title: 'Canonical Provider Film', data_source: 'provider', is_demo: false },
    ],
    [
      DEMO_UUID,
      { id: DEMO_UUID, title: 'Kaveri Gold (Demo)', data_source: 'demo', is_demo: true },
    ],
  ]);
  const queries = [];

  const runQuery = async (sql, params = []) => {
    const text = String(sql);
    queries.push(text);

    // admin_users
    if (/INSERT INTO admin_users/i.test(text)) {
      const id = `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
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
        created_at: new Date().toISOString(),
      };
      users.set(id, row);
      usersByEmail.set(row.email, row);
      return { rows: [row] };
    }
    if (/SELECT id, email, display_name, password_hash/i.test(text)) {
      const u = usersByEmail.get(params[0]);
      return { rows: u ? [{ ...u }] : [] };
    }
    if (/UPDATE admin_users[\s\S]*failed_login_attempts = \$2/i.test(text)) {
      const u = users.get(params[0]);
      if (u) {
        u.failed_login_attempts = params[1];
        u.locked_until = params[2];
        u.updated_at = params[3];
      }
      return { rows: [] };
    }
    if (/UPDATE admin_users[\s\S]*last_login_at = \$2/i.test(text)) {
      const u = users.get(params[0]);
      if (u) {
        u.failed_login_attempts = 0;
        u.locked_until = null;
        u.last_login_at = params[1];
        u.updated_at = params[1];
      }
      return { rows: [] };
    }

    // admin_sessions
    if (/INSERT INTO admin_sessions/i.test(text)) {
      const id = `sess-${seq++}`;
      const row = {
        id,
        user_id: params[0],
        token_hash: params[1],
        expires_at: params[2],
        revoked_at: null,
        created_at: params[3],
        last_seen_at: params[3],
        created_ip_hash: params[4],
        user_agent: params[5],
      };
      sessions.set(row.token_hash, row);
      return { rows: [{ id: row.id, expires_at: row.expires_at }] };
    }
    if (/FROM admin_sessions AS s[\s\S]*JOIN admin_users AS u/i.test(text)) {
      const s = sessions.get(params[0]);
      if (!s) return { rows: [] };
      const u = users.get(s.user_id);
      if (!u) return { rows: [] };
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
      for (const s of sessions.values()) {
        if (s.id === params[0] && s.revoked_at === null) s.revoked_at = params[1];
      }
      return { rows: [] };
    }
    if (/UPDATE admin_sessions SET last_seen_at/i.test(text)) {
      for (const s of sessions.values()) {
        if (s.id === params[0]) s.last_seen_at = params[1];
      }
      return { rows: [] };
    }
    if (/UPDATE admin_sessions[\s\S]*WHERE token_hash = \$1/i.test(text)) {
      const s = sessions.get(params[0]);
      if (s && s.revoked_at === null) {
        s.revoked_at = params[1];
        return { rows: [{ id: s.id, user_id: s.user_id }] };
      }
      return { rows: [] };
    }
    if (/UPDATE admin_sessions[\s\S]*WHERE user_id = \$1/i.test(text)) {
      const revoked = [];
      for (const s of sessions.values()) {
        if (s.user_id === params[0] && s.revoked_at === null) {
          s.revoked_at = params[1];
          revoked.push({ id: s.id });
        }
      }
      return { rows: revoked };
    }

    // admin_audit_logs
    if (/INSERT INTO admin_audit_logs/i.test(text)) {
      const entry = {
        id: `audit-${seq++}`,
        actor_user_id: params[0],
        actor_email: params[1],
        actor_role: params[2],
        action: params[3],
        target_type: params[4],
        target_id: params[5],
        previous_state: params[6] ? JSON.parse(params[6]) : null,
        new_state: params[7] ? JSON.parse(params[7]) : null,
        request_ip_hash: params[8],
        metadata: JSON.parse(params[9] || '{}'),
        created_at: new Date().toISOString(),
      };
      auditLogs.unshift(entry);
      return { rows: [entry] };
    }
    if (/FROM admin_audit_logs/i.test(text)) {
      let rows = [...auditLogs];
      let idx = 0;
      if (text.includes('action = $')) {
        const actionFilter = params[idx++];
        rows = rows.filter((r) => r.action === actionFilter);
      }
      if (text.includes('lower(actor_email) = $')) {
        const emailFilter = params[idx++];
        rows = rows.filter((r) => r.actor_email.toLowerCase() === emailFilter);
      }
      const limit = params[params.length - 1];
      return { rows: rows.slice(0, limit) };
    }

    // Review tables
    if (/SELECT metadata\.provider_name/i.test(text)) {
      return { rows: [...metadata.values()] };
    }
    if (/SELECT provider_name, external_id[\s\S]*FROM provider_movie_metadata/i.test(text)) {
      const hit = metadata.get(`${params[0]}|${params[1]}`);
      return { rows: hit ? [hit] : [] };
    }
    if (/SELECT canonical_movie_id, review_status[\s\S]*FROM provider_movie_match_reviews/i.test(text)) {
      const hit = reviews.get(`${params[0]}|${params[1]}`);
      return { rows: hit ? [hit] : [] };
    }
    if (/SELECT id FROM movies/i.test(text)) {
      const hit = movies.get(params[0]);
      return {
        rows: hit && hit.data_source === 'provider' && hit.is_demo === false ? [{ id: hit.id }] : [],
      };
    }
    if (/INSERT INTO provider_movie_match_reviews/i.test(text)) {
      const key = `${params[0]}|${params[1]}`;
      const row = {
        provider_name: params[0],
        external_id: params[1],
        canonical_movie_id: params[2],
        review_status: params[3],
        review_note: params[4],
        reviewed_by_user_id: params[5] ?? null,
        reviewed_at: new Date().toISOString(),
      };
      reviews.set(key, row);
      return { rows: [row] };
    }
    return { rows: [] };
  };

  return {
    users,
    sessions,
    auditLogs,
    reviews,
    queries,
    pool: {
      query: runQuery,
      async connect() {
        return { query: runQuery, release() {} };
      },
    },
  };
}

function callProxy(proxy, { method = 'GET', url = '/', headers = {}, body = null, remoteAddress = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const req = body !== null
      ? Readable.from([Buffer.from(String(body), 'utf8')])
      : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    req.socket = { remoteAddress };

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
  });
}

async function main() {
  const results = [];

  // 1. Password hashing (scrypt), salt uniqueness, weak password rejection & token hashing
  {
    const h1 = await hashPassword('Strong-Passphrase-1!');
    const h2 = await hashPassword('Strong-Passphrase-1!');
    assert.notEqual(h1, h2, 'Each password hash must use a unique random salt');
    assert.match(h1, /^scrypt\$N=16384,r=8,p=1\$/);
    assert.equal(await verifyPassword('Strong-Passphrase-1!', h1), true);
    assert.equal(await verifyPassword('Wrong-Passphrase-1!', h1), false);
    assert.equal(await verifyPassword('Strong-Passphrase-1!', 'invalid-hash'), false);
    await assert.rejects(() => hashPassword('short'), /at least 12 characters/);

    const tok = generateSessionToken();
    const tokHash = hashOpaqueToken(tok);
    assert.equal(tokHash.length, 64);
    assert.notEqual(tok, tokHash);
    assert.equal(hashClientIp('198.51.100.1', 'salt-a')?.length, 64);
    assert.notEqual(
      hashClientIp('198.51.100.1', 'salt-a'),
      hashClientIp('198.51.100.1', 'salt-b')
    );

    const cleaned = sanitizeAuditValue({
      ok: true,
      password: 'secret',
      token: 'abc',
      nested: { authorization: 'Bearer x', reason: 'safe' },
    });
    assert.deepEqual(cleaned, { ok: true, nested: { reason: 'safe' } });
    results.push('scrypt hashing, random salts, opaque token hashing & audit sanitization');
  }

  // 2. CLI refuses --password=... & fail-closed DB SSL parse
  {
    assert.throws(
      () => parseCreateAdminArgs(['--email=a@b.com', '--name=Admin', '--role=admin', '--password=oops']),
      /forbidden/i
    );
    assert.deepEqual(
      parseCreateAdminArgs(['--email=a@b.com', '--name=Admin User', '--role=reviewer']),
      { email: 'a@b.com', displayName: 'Admin User', role: 'reviewer' }
    );
    assert.deepEqual(shouldUseSsl('not-a-valid-url'), { rejectUnauthorized: true });
    assert.deepEqual(shouldUseSsl('postgres://user:pass@db.example.com/app'), { rejectUnauthorized: true });
    results.push('Admin CLI forbids --password arg & shouldUseSsl() fails closed');
  }

  // 3. Full integration: login, RBAC, expiry, idle timeout, revocation, lockout & atomic audit log
  {
    let clockMs = Date.parse('2026-12-28T10:00:00.000Z');
    const store = makeInMemoryAuthStore();
    const auditLog = createAuditLogService({ pool: store.pool });
    const auth = createAdminAuthService({
      pool: store.pool,
      auditLog,
      nowFn: () => clockMs,
      sessionTtlMs: 60 * 60 * 1000, // 1 hour
      idleTimeoutMs: 10 * 60 * 1000, // 10 min
      maxFailedLogins: 5,
      lockoutDurationMs: 15 * 60 * 1000,
      ipHashSalt: 'test-salt',
    });
    const matching = createTmdbMovieMatchReview({ pool: store.pool });

    const viewer = await auth.createAdminUser({
      email: 'viewer@cinecompare.internal',
      displayName: 'Read Viewer',
      password: 'Viewer-Strong-Pass-1!',
      role: 'viewer',
    });
    const reviewer = await auth.createAdminUser({
      email: 'reviewer@cinecompare.internal',
      displayName: 'Match Reviewer',
      password: 'Reviewer-Strong-Pass-1!',
      role: 'reviewer',
    });
    const admin = await auth.createAdminUser({
      email: 'admin@cinecompare.internal',
      displayName: 'Security Admin',
      password: 'Admin-Strong-Pass-1!',
      role: 'admin',
    });

    const proxy = createProxyServer({
      autoConnectDb: false,
      authService: auth,
      auditLogService: auditLog,
      matchingService: matching,
      allowedOrigins: ['https://admin.cinecompare.internal'],
      enableHsts: true,
      authRateLimitMax: 20,
      reviewRateLimitMax: 50,
      rateLimitMax: 200,
    });

    // Server timeouts present (Slowloris hardening)
    assert.ok(proxy.headersTimeout > 0 && proxy.requestTimeout > 0 && proxy.keepAliveTimeout > 0);

    // Login as viewer, reviewer, admin
    const login = async (email, password, extra = {}) =>
      callProxy(proxy, {
        method: 'POST',
        url: '/api/auth/admin/login',
        headers: { 'Content-Type': 'application/json', ...extra.headers },
        body: JSON.stringify({ email, password }),
        remoteAddress: extra.remoteAddress || '127.0.0.1',
      });

    const vLoginRes = await login(viewer.email, 'Viewer-Strong-Pass-1!');
    assert.equal(vLoginRes.statusCode, 200);
    assert.equal(vLoginRes.headers['Content-Security-Policy'], "default-src 'none'; frame-ancestors 'none'");
    assert.match(vLoginRes.headers['Strict-Transport-Security'], /max-age=31536000/);
    const vSess = JSON.parse(vLoginRes.body);
    assert.equal(vSess.user.role, 'viewer');
    // Plaintext token must NEVER be stored in admin_sessions
    assert.equal(store.sessions.has(vSess.token), false);
    assert.equal(store.sessions.has(hashOpaqueToken(vSess.token)), true);

    const rLoginRes = await login(reviewer.email, 'Reviewer-Strong-Pass-1!');
    const rSess = JSON.parse(rLoginRes.body);
    const aLoginRes = await login(admin.email, 'Admin-Strong-Pass-1!');
    const aSess = JSON.parse(aLoginRes.body);

    // /me endpoint returns identity & role
    const meRes = await callProxy(proxy, {
      method: 'GET',
      url: '/api/auth/admin/me',
      headers: { Authorization: `Bearer ${rSess.token}` },
    });
    assert.equal(meRes.statusCode, 200);
    assert.equal(JSON.parse(meRes.body).user.email, reviewer.email);

    // RBAC: viewer can read pending, cannot decide (403), cannot read audit logs (403)
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'GET',
          url: '/api/review/tmdb/pending',
          headers: { Authorization: `Bearer ${vSess.token}` },
        })
      ).statusCode,
      200
    );
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/review/tmdb/decision',
          headers: {
            Authorization: `Bearer ${vSess.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ externalId: '701', decision: 'reject' }),
        })
      ).statusCode,
      403
    );
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'GET',
          url: '/api/review/tmdb/audit-logs',
          headers: { Authorization: `Bearer ${vSess.token}` },
        })
      ).statusCode,
      403
    );

    // RBAC: reviewer can approve (writes atomic audit log with previous_state=null)
    const approveRes = await callProxy(proxy, {
      method: 'POST',
      url: '/api/review/tmdb/decision',
      headers: {
        Authorization: `Bearer ${rSess.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        externalId: '701',
        decision: 'approve',
        canonicalMovieId: PROVIDER_UUID,
        reviewNote: 'Matched manually',
      }),
    });
    assert.equal(approveRes.statusCode, 200);

    // Admin re-reviews (rejects) -> captures previousState from reviewer's approval!
    const rejectRes = await callProxy(proxy, {
      method: 'POST',
      url: '/api/review/tmdb/decision',
      headers: {
        Authorization: `Bearer ${aSess.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        externalId: '701',
        decision: 'reject',
        canonicalMovieId: null,
        reviewNote: 'Re-checked title mismatch',
      }),
    });
    assert.equal(rejectRes.statusCode, 200);

    // Reviewer blocked from audit logs (403) and revoking another user's sessions (403)
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'GET',
          url: '/api/review/tmdb/audit-logs',
          headers: { Authorization: `Bearer ${rSess.token}` },
        })
      ).statusCode,
      403
    );
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'POST',
          url: '/api/auth/admin/revoke-sessions',
          headers: {
            Authorization: `Bearer ${rSess.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ userId: viewer.id }),
        })
      ).statusCode,
      403
    );

    // Admin reads audit logs & verifies approve + reject transitions with actor identities
    const auditRes = await callProxy(proxy, {
      method: 'GET',
      url: '/api/review/tmdb/audit-logs?limit=20',
      headers: { Authorization: `Bearer ${aSess.token}` },
    });
    assert.equal(auditRes.statusCode, 200);
    const logs = JSON.parse(auditRes.body).items;
    const rejectLog = logs.find((l) => l.action === 'review.rejected');
    const approveLog = logs.find((l) => l.action === 'review.approved');
    assert.ok(approveLog && approveLog.actor_email === reviewer.email && approveLog.previous_state === null);
    assert.ok(
      rejectLog &&
        rejectLog.actor_email === admin.email &&
        rejectLog.previous_state?.reviewStatus === 'approved' &&
        rejectLog.new_state?.reviewStatus === 'rejected'
    );
    assert.equal(
      store.queries.some((q) => /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(movies|showtimes|cinemas)\b/i.test(q)),
      false
    );

    // CORS strict allowlist: allowed echoed, disallowed omitted & blocked on POST (403)
    const allowedPreflight = await callProxy(proxy, {
      method: 'OPTIONS',
      url: '/api/auth/admin/login',
      headers: { Origin: 'https://admin.cinecompare.internal' },
    });
    assert.equal(allowedPreflight.statusCode, 204);
    assert.equal(allowedPreflight.headers['Access-Control-Allow-Origin'], 'https://admin.cinecompare.internal');

    const badPreflight = await callProxy(proxy, {
      method: 'OPTIONS',
      url: '/api/auth/admin/login',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(badPreflight.statusCode, 403);
    assert.equal(badPreflight.headers['Access-Control-Allow-Origin'], undefined);

    const badPost = await callProxy(proxy, {
      method: 'POST',
      url: '/api/auth/admin/login',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ email: viewer.email, password: 'x' }),
    });
    assert.equal(badPost.statusCode, 403);

    // Logout revokes token immediately
    const logoutRes = await callProxy(proxy, {
      method: 'POST',
      url: '/api/auth/admin/logout',
      headers: { Authorization: `Bearer ${vSess.token}` },
    });
    assert.equal(logoutRes.statusCode, 200);
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'GET',
          url: '/api/auth/admin/me',
          headers: { Authorization: `Bearer ${vSess.token}` },
        })
      ).statusCode,
      401
    );

    // Admin revokes reviewer sessions immediately
    const revokeRes = await callProxy(proxy, {
      method: 'POST',
      url: '/api/auth/admin/revoke-sessions',
      headers: {
        Authorization: `Bearer ${aSess.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: reviewer.id }),
    });
    assert.equal(revokeRes.statusCode, 200);
    assert.equal(JSON.parse(revokeRes.body).revokedCount, 1);
    assert.equal(
      (
        await callProxy(proxy, {
          method: 'GET',
          url: '/api/auth/admin/me',
          headers: { Authorization: `Bearer ${rSess.token}` },
        })
      ).statusCode,
      401
    );

    // Idle timeout expires admin session after 11 minutes of inactivity
    clockMs += 11 * 60 * 1000;
    const idleExpired = await callProxy(proxy, {
      method: 'GET',
      url: '/api/auth/admin/me',
      headers: { Authorization: `Bearer ${aSess.token}` },
    });
    assert.equal(idleExpired.statusCode, 401);
    assert.equal(JSON.parse(idleExpired.body).error, 'SESSION_EXPIRED');

    // Absolute expiry after 61 minutes even if active every 5 minutes
    const freshAdmin = JSON.parse((await login(admin.email, 'Admin-Strong-Pass-1!')).body);
    for (let i = 0; i < 11; i++) {
      clockMs += 5 * 60 * 1000;
      const keepAlive = await callProxy(proxy, {
        method: 'GET',
        url: '/api/auth/admin/me',
        headers: { Authorization: `Bearer ${freshAdmin.token}` },
      });
      assert.equal(keepAlive.statusCode, 200);
    }
    clockMs += 6 * 60 * 1000; // total 61 min > 60 min absolute TTL
    const absExpired = await callProxy(proxy, {
      method: 'GET',
      url: '/api/auth/admin/me',
      headers: { Authorization: `Bearer ${freshAdmin.token}` },
    });
    assert.equal(absExpired.statusCode, 401);

    // Brute-force lockout after 5 wrong passwords + generic 401 (no email enumeration)
    const unknownRes = await login('nobody@cinecompare.internal', 'Wrong-Pass-123!');
    assert.equal(unknownRes.statusCode, 401);
    assert.equal(JSON.parse(unknownRes.body).message, 'Invalid email or password.');

    for (let i = 0; i < 5; i++) {
      const failRes = await login(viewer.email, 'Wrong-Pass-123!');
      assert.equal(failRes.statusCode, 401);
      assert.equal(JSON.parse(failRes.body).message, 'Invalid email or password.');
    }
    const lockedRes = await login(viewer.email, 'Viewer-Strong-Pass-1!');
    assert.equal(lockedRes.statusCode, 429);
    assert.equal(JSON.parse(lockedRes.body).error, 'ACCOUNT_LOCKED');
    assert.ok(Number(lockedRes.headers['Retry-After']) > 0);

    // Per-IP login rate limit (separate tight proxy)
    const tightProxy = createProxyServer({
      autoConnectDb: false,
      authService: auth,
      authRateLimitMax: 2,
      rateLimitMax: 100,
    });
    assert.equal(
      (await callProxy(tightProxy, { method: 'POST', url: '/api/auth/admin/login', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x@y.com', password: 'z' }), remoteAddress: '203.0.113.5' })).statusCode,
      401
    );
    assert.equal(
      (await callProxy(tightProxy, { method: 'POST', url: '/api/auth/admin/login', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x@y.com', password: 'z' }), remoteAddress: '203.0.113.5' })).statusCode,
      401
    );
    assert.equal(
      (await callProxy(tightProxy, { method: 'POST', url: '/api/auth/admin/login', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x@y.com', password: 'z' }), remoteAddress: '203.0.113.5' })).statusCode,
      429
    );

    // Verify no static token fallback even if env var is set
    const prevEnv = process.env.CINECOMPARE_REVIEW_ADMIN_TOKEN;
    process.env.CINECOMPARE_REVIEW_ADMIN_TOKEN = 'env_static_should_never_work';
    try {
      const staticAttempt = await callProxy(proxy, {
        method: 'GET',
        url: '/api/review/tmdb/pending',
        headers: { Authorization: 'Bearer env_static_should_never_work' },
      });
      assert.equal(staticAttempt.statusCode, 401);
    } finally {
      if (prevEnv === undefined) delete process.env.CINECOMPARE_REVIEW_ADMIN_TOKEN;
      else process.env.CINECOMPARE_REVIEW_ADMIN_TOKEN = prevEnv;
    }

    results.push('Login, RBAC, idle/absolute expiry, logout, revocation, atomic audit, CORS/CSP/HSTS, lockout & static token removal');
  }

  // 4. Static hygiene: server/cinemaProxySkeleton.mjs never reads CINECOMPARE_REVIEW_ADMIN_TOKEN from env
  {
    const proxySrc = fs.readFileSync(path.join(projectRoot, 'server/cinemaProxySkeleton.mjs'), 'utf8');
    assert.equal(
      proxySrc.includes('process.env.CINECOMPARE_REVIEW_ADMIN_TOKEN'),
      false,
      'Proxy must not read deprecated CINECOMPARE_REVIEW_ADMIN_TOKEN'
    );
    results.push('Proxy confirms zero reads of deprecated CINECOMPARE_REVIEW_ADMIN_TOKEN');
  }

  console.log('--- CINECOMPARE STAGE D1 AUTH & SECURITY TEST REPORT ---');
  for (const label of results) {
    console.log(`PASS  ${label}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, 0 failed`);
}

main().catch((err) => {
  console.error('FAIL  admin-auth-security-check:', err);
  process.exit(1);
});
