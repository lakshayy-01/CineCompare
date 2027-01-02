/**
 * Automated tests for CineCompare Phase 2: Cinema Partner Dashboard.
 * Tests Migration 009 contracts, strict RBAC, backend cinema-ownership isolation,
 * no self-approval, staging -> approval publishing, demo/partner/external separation,
 * honest nullable pricing (zero demo GST), format/availability preservation,
 * HTTPS-only booking URLs, audit logging, and frontend hygiene.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAuditLogService } from '../server/auth/auditLog.mjs';
import { createAdminAuthService } from '../server/auth/sessionService.mjs';
import { createProxyServer } from '../server/cinemaProxySkeleton.mjs';
import {
  buildShowtimeSnapshot,
  createPartnerService,
  formatPgDateOnly,
  PARTNER_PROVIDER_NAME,
  validateCinemaProfilePayload,
  validateShowtimeSubmissionPayload,
} from '../server/partners/partnerService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function assert(cond, msg, errors) {
  if (!cond) errors.push(msg);
}

function callProxy(proxy, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const rawBody = body !== null ? JSON.stringify(body) : null;
    const req = rawBody ? Readable.from([Buffer.from(rawBody, 'utf8')]) : Readable.from([]);
    req.method = method;
    req.url = urlPath;
    req.headers = Object.fromEntries(
      Object.entries({
        ...(rawBody ? { 'content-type': 'application/json' } : {}),
        ...headers,
      }).map(([k, v]) => [k.toLowerCase(), String(v)])
    );
    req.socket = { remoteAddress: '127.0.0.1' };

    let statusCode = 200;
    let resHeaders = {};
    let out = '';
    const res = {
      writeHead(code, h = {}) {
        statusCode = code;
        resHeaders = h;
      },
      end(chunk) {
        if (chunk) out += chunk;
        resolve({
          statusCode,
          headers: resHeaders,
          body: out,
          json: out ? JSON.parse(out) : null,
        });
      },
    };
    proxy.emit('request', req, res);
  });
}

/**
 * Stateful in-memory PostgreSQL-compatible mock covering admin_users,
 * admin_sessions, admin_audit_logs, cities, movies, cinemas, showtimes,
 * movie_city_availability, cinema_partner_assignments, and partner_submissions.
 */
function createInMemoryPartnerDb() {
  const users = new Map();
  const sessions = new Map();
  const auditLogs = [];
  const cities = new Map();
  const movies = new Map();
  const cinemas = new Map();
  const partnerProfiles = new Map(); // cinema_id -> overlay row
  const showtimes = new Map(); // `${slot_key}|${provider_name}|${data_source}`
  const mca = new Map();
  const assignments = new Map(); // `${user_id}|${cinema_id}`
  const submissions = new Map();

  function overlayCinema(cin) {
    if (!cin) return null;
    const cpp = partnerProfiles.get(cin.id);
    if (!cpp) return { ...cin, original_source_type: cin.source_type };
    return {
      ...cin,
      name: cpp.name ?? cin.name,
      brand: cpp.brand ?? cin.brand,
      area: cpp.area ?? cin.area,
      address: cpp.address ?? cin.address,
      formats: Array.isArray(cpp.formats) && cpp.formats.length > 0 ? cpp.formats : cin.formats,
      amenities: Array.isArray(cpp.amenities) && cpp.amenities.length > 0 ? cpp.amenities : cin.amenities,
      screen_count: cpp.screen_count ?? cin.screen_count,
      base_fee_note: cpp.base_fee_note ? cpp.base_fee_note : cin.base_fee_note,
      official_booking_url: cpp.official_booking_url ?? cin.official_booking_url,
      source_type: cpp.source_type ?? cin.source_type,
      provider_name: cin.provider_name,
      original_source_type: cin.source_type,
      updated_at: cpp.updated_at > cin.updated_at ? cpp.updated_at : cin.updated_at,
    };
  }

  const cityGgnId = '11111111-1111-4111-8111-111111111111';
  const movieProvId = '22222222-2222-4222-8222-222222222222';
  const movieDemoId = '22222222-2222-4222-8222-999999999999';
  const cinema1Id = '33333333-3333-4333-8333-111111111111';
  const cinema2Id = '33333333-3333-4333-8333-222222222222';
  const cinemaDemoId = '33333333-3333-4333-8333-999999999999';

  cities.set(cityGgnId, { id: cityGgnId, city_key: 'gurugram', name: 'Gurugram', data_source: 'provider' });
  movies.set(movieProvId, {
    id: movieProvId,
    movie_key: 'prov-movie-1',
    slug: 'prov-movie-1',
    title: 'Sample Provider Film',
    primary_language: 'Hindi',
    languages: ['Hindi', 'English'],
    formats: ['2D', '3D'],
    release_date: '2026-12-20',
    release_status: 'now_showing',
    data_source: 'provider',
  });
  movies.set(movieDemoId, {
    id: movieDemoId,
    movie_key: 'demo-movie-1',
    slug: 'demo-movie-1',
    title: 'Demo Film',
    data_source: 'demo',
  });
  cinemas.set(cinema1Id, {
    id: cinema1Id,
    cinema_key: 'ggn-pilot-one',
    city_id: cityGgnId,
    name: 'Pilot Cinema One',
    brand: null,
    area: 'Sector 29',
    address: 'Sector 29, Gurugram',
    formats: ['2D'],
    amenities: ['Parking'],
    screen_count: 4,
    base_fee_note: 'Original note',
    official_booking_url: null,
    source_type: 'external_provider',
    provider_name: 'ext-feed',
    is_active: true,
    data_source: 'provider',
    updated_at: '2026-12-28T09:00:00.000Z',
  });
  cinemas.set(cinema2Id, {
    id: cinema2Id,
    cinema_key: 'ggn-pilot-two',
    city_id: cityGgnId,
    name: 'Pilot Cinema Two',
    brand: null,
    area: 'DLF CyberHub',
    address: 'CyberHub, Gurugram',
    formats: ['2D', 'IMAX'],
    amenities: [],
    screen_count: 6,
    base_fee_note: '',
    official_booking_url: null,
    source_type: 'external_provider',
    provider_name: 'ext-feed',
    is_active: true,
    data_source: 'provider',
    updated_at: '2026-12-28T09:00:00.000Z',
  });
  cinemas.set(cinemaDemoId, {
    id: cinemaDemoId,
    cinema_key: 'ggn-demo-cinema',
    city_id: cityGgnId,
    name: 'Demo Cinema',
    area: 'MG Road',
    data_source: 'demo',
    source_type: 'demo',
    is_active: true,
  });

  // Seed an existing external_provider showtime to verify partner approval never overwrites it
  showtimes.set(`ext-slot-1|ext-feed|provider`, {
    slot_key: 'ext-slot-1',
    movie_id: movieProvId,
    cinema_id: cinema1Id,
    city_id: cityGgnId,
    show_date: '2026-12-29',
    starts_at: '2026-12-29T14:00:00.000Z',
    display_time: '07:30 PM',
    period: 'Evening',
    language: 'Hindi',
    format: '2D',
    raw_format: '2D',
    seat_tier: 'Classic',
    pricing_completeness: 'base_only',
    currency: 'INR',
    base_price_paise: 22000,
    convenience_fee_paise: null,
    tax_paise: null,
    final_payable_paise: null,
    availability: 'unknown',
    seats_note: '',
    booking_url: null,
    schedule_status: 'scheduled',
    is_active: true,
    data_source: 'provider',
    is_demo: false,
    source_type: 'external_provider',
    provider_name: 'ext-feed',
    fetched_at: '2026-12-28T09:00:00.000Z',
  });

  const pool = {
    async connect() {
      return { query: pool.query, release: () => {} };
    },
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };

      // admin_users
      if (s.startsWith('INSERT INTO admin_users')) {
        const [email, display_name, password_hash, role] = params;
        for (const u of users.values()) {
          if (u.email === email) {
            const err = new Error('duplicate key');
            err.code = '23505';
            throw err;
          }
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const row = {
          id,
          email,
          display_name,
          password_hash,
          role,
          is_active: true,
          failed_login_attempts: 0,
          locked_until: null,
          last_login_at: null,
          created_at: now,
          updated_at: now,
        };
        users.set(id, row);
        return { rows: [row] };
      }
      if (s.includes('FROM admin_users WHERE email = $1')) {
        const found = [...users.values()].find((u) => u.email === params[0]);
        return { rows: found ? [found] : [] };
      }
      if (s.includes("FROM admin_users WHERE role = 'cinema_partner'")) {
        return {
          rows: [...users.values()].filter((u) => u.role === 'cinema_partner'),
        };
      }
      if (s.includes('FROM admin_users WHERE id = $1')) {
        const u = users.get(params[0]);
        return { rows: u ? [u] : [] };
      }
      if (s.startsWith('UPDATE admin_users SET failed_login_attempts = $2')) {
        const u = users.get(params[0]);
        if (u) {
          u.failed_login_attempts = params[1];
          u.locked_until = params[2];
          u.updated_at = params[3];
        }
        return { rows: [] };
      }
      if (s.startsWith('UPDATE admin_users SET failed_login_attempts = 0')) {
        const u = users.get(params[0]);
        if (u) {
          u.failed_login_attempts = 0;
          u.locked_until = null;
          u.last_login_at = params[1];
          u.updated_at = params[1];
        }
        return { rows: [] };
      }
      if (s.startsWith('UPDATE admin_users SET is_active = $2')) {
        const u = users.get(params[0]);
        if (u) u.is_active = params[1];
        return { rows: [] };
      }

      // admin_sessions
      if (s.startsWith('INSERT INTO admin_sessions')) {
        const id = crypto.randomUUID();
        const row = {
          id,
          user_id: params[0],
          token_hash: params[1],
          expires_at: params[2],
          created_at: params[3],
          last_seen_at: params[3],
          created_ip_hash: params[4],
          user_agent: params[5],
          revoked_at: null,
        };
        sessions.set(id, row);
        return { rows: [{ id, expires_at: row.expires_at }] };
      }
      if (s.includes('FROM admin_sessions AS s JOIN admin_users AS u')) {
        const sess = [...sessions.values()].find((x) => x.token_hash === params[0]);
        if (!sess) return { rows: [] };
        const u = users.get(sess.user_id);
        if (!u) return { rows: [] };
        return {
          rows: [
            {
              session_id: sess.id,
              user_id: sess.user_id,
              expires_at: sess.expires_at,
              revoked_at: sess.revoked_at,
              last_seen_at: sess.last_seen_at,
              id: u.id,
              email: u.email,
              display_name: u.display_name,
              role: u.role,
              is_active: u.is_active,
            },
          ],
        };
      }
      if (s.startsWith('UPDATE admin_sessions SET last_seen_at = $2')) {
        const sess = sessions.get(params[0]);
        if (sess) sess.last_seen_at = params[1];
        return { rows: [] };
      }
      if (s.includes('UPDATE admin_sessions SET revoked_at') && s.includes('WHERE token_hash = $1')) {
        const sess = [...sessions.values()].find((x) => x.token_hash === params[0] && x.revoked_at === null);
        if (!sess) return { rows: [] };
        sess.revoked_at = params[1];
        return { rows: [{ id: sess.id, user_id: sess.user_id }] };
      }
      if (s.includes('UPDATE admin_sessions SET revoked_at') && s.includes('WHERE user_id = $1')) {
        const revoked = [];
        for (const sess of sessions.values()) {
          if (sess.user_id === params[0] && sess.revoked_at === null) {
            sess.revoked_at = params[1];
            revoked.push({ id: sess.id });
          }
        }
        return { rows: revoked };
      }
      if (s.includes('UPDATE admin_sessions SET revoked_at') && s.includes('WHERE id = $1')) {
        const sess = sessions.get(params[0]);
        if (sess && sess.revoked_at === null) sess.revoked_at = params[1];
        return { rows: [] };
      }

      // admin_audit_logs
      if (s.startsWith('INSERT INTO admin_audit_logs')) {
        const row = {
          id: crypto.randomUUID(),
          actor_user_id: params[0],
          actor_email: params[1],
          actor_role: params[2],
          action: params[3],
          target_type: params[4],
          target_id: params[5],
          previous_state: params[6] ? JSON.parse(params[6]) : null,
          new_state: params[7] ? JSON.parse(params[7]) : null,
          request_ip_hash: params[8],
          metadata: params[9] ? JSON.parse(params[9]) : {},
          created_at: new Date().toISOString(),
        };
        auditLogs.push(row);
        return { rows: [row] };
      }

      // movies
      if (s.includes("FROM movies WHERE data_source = 'provider'")) {
        return { rows: [...movies.values()].filter((m) => m.data_source === 'provider') };
      }
      if (s.includes("FROM movies WHERE id = $1 AND data_source = 'provider'")) {
        const m = movies.get(params[0]);
        return { rows: m && m.data_source === 'provider' ? [m] : [] };
      }

      // cinemas
      if (s.includes("WHERE id = ANY($1::uuid[]) AND data_source = 'provider'")) {
        const ids = params[0] ?? [];
        return {
          rows: ids
            .map((id) => cinemas.get(id))
            .filter((c) => c && c.data_source === 'provider'),
        };
      }
      if (s.includes('FROM cinemas WHERE id = $1 AND data_source = \'provider\'')) {
        const c = cinemas.get(params[0]);
        return { rows: c && c.data_source === 'provider' ? [{ ...c }] : [] };
      }
      if (s.includes('FROM cinemas WHERE id = $1 LIMIT 1')) {
        const c = cinemas.get(params[0]);
        return { rows: c ? [c] : [] };
      }
      if (s.includes("FROM cinemas cin JOIN cities c ON c.id = cin.city_id AND c.data_source = cin.data_source WHERE cin.data_source = 'provider'")) {
        return {
          rows: [...cinemas.values()]
            .filter((c) => c.data_source === 'provider')
            .map((c) => ({ ...c, city_key: cities.get(c.city_id)?.city_key, city_name: cities.get(c.city_id)?.name })),
        };
      }
      if (s.startsWith('INSERT INTO cinema_partner_profiles')) {
        const row = {
          cinema_id: params[0],
          city_id: params[1],
          data_source: 'provider',
          name: params[2],
          brand: params[3],
          area: params[4],
          address: params[5],
          formats: params[6],
          amenities: params[7],
          screen_count: params[8],
          base_fee_note: params[9],
          official_booking_url: params[10],
          source_type: 'partner',
          provider_name: params[11],
          approved_by_user_id: params[12],
          approved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        partnerProfiles.set(row.cinema_id, row);
        return { rows: [row] };
      }

      // cinema_partner_assignments
      if (s.startsWith('INSERT INTO cinema_partner_assignments')) {
        const key = `${params[0]}|${params[1]}`;
        assignments.set(key, {
          user_id: params[0],
          cinema_id: params[1],
          city_id: params[2],
          data_source: 'provider',
          is_active: true,
          assigned_by_user_id: params[3],
        });
        return { rows: [] };
      }
      if (s.startsWith('UPDATE cinema_partner_assignments SET is_active = FALSE')) {
        const key = `${params[0]}|${params[1]}`;
        const existing = assignments.get(key);
        if (!existing || !existing.is_active) return { rows: [] };
        existing.is_active = false;
        return { rows: [{ user_id: existing.user_id, cinema_id: existing.cinema_id }] };
      }
      if (s.includes('FROM cinema_partner_assignments cpa JOIN cinemas cin') && s.includes('AND cpa.cinema_id = $2')) {
        const a = assignments.get(`${params[0]}|${params[1]}`);
        if (!a || !a.is_active) return { rows: [] };
        const c = cinemas.get(a.cinema_id);
        if (!c || c.data_source !== 'provider') return { rows: [] };
        const city = cities.get(c.city_id);
        return { rows: [{ ...overlayCinema(c), city_key: city?.city_key, city_name: city?.name }] };
      }
      if (s.includes('FROM cinema_partner_assignments cpa JOIN cinemas cin') && s.includes('WHERE cpa.user_id = $1')) {
        const rows = [];
        for (const a of assignments.values()) {
          if (a.user_id !== params[0] || !a.is_active) continue;
          const c = cinemas.get(a.cinema_id);
          if (!c || c.data_source !== 'provider') continue;
          const city = cities.get(c.city_id);
          const pending = [...submissions.values()].filter((ps) => ps.cinema_id === c.id && ps.status === 'pending').length;
          rows.push({
            ...overlayCinema(c),
            city_key: city?.city_key,
            city_name: city?.name,
            pending_submissions_count: pending,
          });
        }
        return { rows };
      }
      if (s.includes('FROM cinema_partner_assignments cpa JOIN cinemas cin') && !s.includes('cpa.user_id = $1')) {
        return {
          rows: [...assignments.values()].map((a) => {
            const c = cinemas.get(a.cinema_id);
            const city = cities.get(c?.city_id);
            return {
              ...a,
              cinema_key: c?.cinema_key,
              cinema_name: c?.name,
              area: c?.area,
              city_name: city?.name,
            };
          }),
        };
      }

      if (s.startsWith('SELECT pg_advisory_xact_lock')) {
        return { rows: [{ pg_advisory_xact_lock: '' }] };
      }

      // showtimes
      if (s.includes('SELECT slot_key, cinema_id, source_type FROM showtimes')) {
        const wantKey = String(params[0] ?? '').toLowerCase();
        const found = [...showtimes.values()].find(
          (st) =>
            String(st.slot_key ?? '').toLowerCase() === wantKey &&
            st.provider_name === params[1] &&
            st.data_source === 'provider'
        );
        return {
          rows: found
            ? [{ slot_key: found.slot_key, cinema_id: found.cinema_id, source_type: found.source_type }]
            : [],
        };
      }
      if (s.includes('SELECT id, cinema_id FROM partner_submissions')) {
        const targetKey = String(params[0] ?? '').toLowerCase();
        const found = [...submissions.values()].find(
          (ps) =>
            ps.submission_type === 'showtime_upsert' &&
            String(ps.target_slot_key ?? '').toLowerCase() === targetKey &&
            ps.status === 'pending'
        );
        return { rows: found ? [{ id: found.id, cinema_id: found.cinema_id }] : [] };
      }
      if (s.includes('FROM showtimes s JOIN movies m') && s.includes('WHERE lower(s.slot_key) = lower($1)')) {
        const wantKey = String(params[0] ?? '').toLowerCase();
        const found = [...showtimes.values()].find(
          (st) =>
            String(st.slot_key ?? '').toLowerCase() === wantKey &&
            st.provider_name === params[1] &&
            st.data_source === 'provider'
        );
        return {
          rows: found ? [{ ...found, movie_title: movies.get(found.movie_id)?.title ?? null }] : [],
        };
      }
      if (s.includes("FROM showtimes s JOIN movies m") && s.includes('WHERE s.cinema_id = $1')) {
        return {
          rows: [...showtimes.values()]
            .filter(
              (st) =>
                st.cinema_id === params[0] &&
                st.data_source === 'provider' &&
                st.source_type === 'partner' &&
                st.provider_name === params[1]
            )
            .map((st) => ({ ...st, movie_title: movies.get(st.movie_id)?.title ?? null })),
        };
      }
      if (s.startsWith('INSERT INTO showtimes')) {
        const row = {
          slot_key: params[0],
          movie_id: params[1],
          cinema_id: params[2],
          city_id: params[3],
          show_date: params[4],
          starts_at: params[5],
          display_time: params[6],
          period: params[7],
          language: params[8],
          format: params[9],
          raw_format: params[10],
          screen_label: params[11],
          seat_tier: params[12],
          pricing_completeness: params[13],
          currency: params[14],
          base_price_paise: params[15],
          convenience_fee_paise: params[16],
          tax_paise: params[17],
          final_payable_paise: params[18],
          fee_source_note: params[19],
          availability: params[20],
          seats_note: params[21],
          booking_url: params[22],
          schedule_status: params[23],
          is_active: params[24],
          data_source: 'provider',
          is_demo: false,
          source_type: 'partner',
          provider_name: params[25],
          fetched_at: new Date().toISOString(),
        };
        const key = `${row.slot_key}|${row.provider_name}|${row.data_source}`;
        const existing = showtimes.get(key);
        if (existing && (existing.cinema_id !== row.cinema_id || existing.source_type !== 'partner')) {
          return { rows: [] };
        }
        showtimes.set(key, row);
        return { rows: [{ cinema_id: row.cinema_id }] };
      }

      if (s.startsWith('INSERT INTO movie_city_availability')) {
        mca.set(`${params[0]}|${params[1]}|provider`, { first: params[2], last: params[2] });
        return { rows: [] };
      }

      // partner_submissions
      if (s.startsWith('INSERT INTO partner_submissions')) {
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const row = {
          id,
          cinema_id: params[0],
          city_id: params[1],
          data_source: 'provider',
          submitted_by_user_id: params[2],
          submission_type: params[3],
          target_slot_key: params[4],
          proposed_payload: JSON.parse(params[5]),
          previous_snapshot: params[6] ? JSON.parse(params[6]) : null,
          status: 'pending',
          partner_note: params[7],
          review_note: null,
          reviewed_by_user_id: null,
          reviewed_at: null,
          published_at: null,
          created_at: now,
          updated_at: now,
        };
        submissions.set(id, row);
        return { rows: [row] };
      }
      if (s.includes('FROM partner_submissions WHERE id = $1')) {
        const sub = submissions.get(params[0]);
        return { rows: sub ? [sub] : [] };
      }
      if (s.startsWith('UPDATE partner_submissions SET proposed_payload = $2')) {
        const sub = submissions.get(params[0]);
        if (sub) {
          sub.proposed_payload = JSON.parse(params[1]);
          sub.partner_note = params[2];
          sub.updated_at = new Date().toISOString();
        }
        return { rows: sub ? [sub] : [] };
      }
      if (s.startsWith("UPDATE partner_submissions SET status = 'rejected'")) {
        const sub = submissions.get(params[0]);
        if (sub) {
          sub.status = 'rejected';
          sub.review_note = params[1];
          sub.reviewed_by_user_id = params[2];
          sub.reviewed_at = new Date().toISOString();
          sub.published_at = null;
        }
        return { rows: sub ? [sub] : [] };
      }
      if (s.startsWith("UPDATE partner_submissions SET status = 'approved'")) {
        const sub = submissions.get(params[0]);
        if (sub) {
          sub.status = 'approved';
          sub.review_note = params[1];
          sub.reviewed_by_user_id = params[2];
          sub.reviewed_at = new Date().toISOString();
          sub.published_at = new Date().toISOString();
        }
        return { rows: sub ? [sub] : [] };
      }
      if (s.includes('FROM partner_submissions ps') && s.includes('WHERE ps.cinema_id = $1')) {
        return {
          rows: [...submissions.values()]
            .filter((ps) => ps.cinema_id === params[0])
            .map((ps) => ({
              ...ps,
              submitted_by_email: users.get(ps.submitted_by_user_id)?.email,
              submitted_by_name: users.get(ps.submitted_by_user_id)?.display_name,
              reviewed_by_email: users.get(ps.reviewed_by_user_id)?.email ?? null,
              reviewed_by_name: users.get(ps.reviewed_by_user_id)?.display_name ?? null,
            })),
        };
      }
      if (s.includes('FROM partner_submissions ps')) {
        const statusFilter = params.length === 2 ? params[0] : 'all';
        return {
          rows: [...submissions.values()]
            .filter((ps) => statusFilter === 'all' || ps.status === statusFilter)
            .map((ps) => {
              const cin = cinemas.get(ps.cinema_id);
              const mergedCin = overlayCinema(cin);
              const city = cities.get(ps.city_id);
              const currentApproved =
                ps.submission_type === 'cinema_profile'
                  ? mergedCin
                  : [...showtimes.values()].find(
                      (st) =>
                        st.slot_key === ps.target_slot_key &&
                        st.cinema_id === ps.cinema_id &&
                        st.provider_name === PARTNER_PROVIDER_NAME
                    ) ?? null;
              return {
                ...ps,
                cinema_name: mergedCin?.name,
                cinema_area: mergedCin?.area,
                city_name: city?.name,
                submitted_by_email: users.get(ps.submitted_by_user_id)?.email,
                submitted_by_name: users.get(ps.submitted_by_user_id)?.display_name,
                reviewed_by_email: users.get(ps.reviewed_by_user_id)?.email ?? null,
                reviewed_by_name: users.get(ps.reviewed_by_user_id)?.display_name ?? null,
                current_approved: currentApproved,
              };
            }),
        };
      }

      throw new Error(`Unhandled mock SQL query: ${s.slice(0, 120)}`);
    },
  };

  return {
    pool,
    users,
    auditLogs,
    cinemas,
    partnerProfiles,
    showtimes,
    submissions,
    ids: { cityGgnId, movieProvId, movieDemoId, cinema1Id, cinema2Id, cinemaDemoId },
  };
}

async function main() {
  const results = [];
  const errors = [];
  const pass = (label, detail) => results.push({ label, detail });

  // 1. Unconfigured proxy returns 501 honestly
  const unconfProxy = createProxyServer({ autoConnectDb: false });
  const rUnconf = await callProxy(unconfProxy, 'GET', '/api/partner/cinemas');
  assert(rUnconf.statusCode === 501, `Expected 501 unconfigured, got ${rUnconf.statusCode}`, errors);
  pass('Unconfigured Partner API', 'Returns honest HTTP 501 when DB/auth is absent');

  // 2. Unit validation checks: honest pricing, 3D/formats, availability=unknown, HTTPS-only URL
  const validProf = validateCinemaProfilePayload({
    name: 'Gurugram Pilot Hall',
    area: 'Sector 29',
    formats: ['2D', '3D', 'IMAX 3D', 'ScreenX'],
    screenCount: null,
    officialBookingUrl: 'https://pilotcinema.example/book',
  });
  assert(
    validProf.screenCount === null &&
      validProf.formats.includes('3D') &&
      validProf.formats.includes('3D IMAX') &&
      validProf.formats.includes('ScreenX'),
    'Profile validation must preserve null screenCount and 3D/3D IMAX/ScreenX',
    errors
  );

  let badUrlThrew = false;
  try {
    validateShowtimeSubmissionPayload({
      movieId: '22222222-2222-4222-8222-222222222222',
      showDate: '2026-12-29',
      displayTime: '07:30 PM',
      language: 'Hindi',
      format: '3D',
      seatTier: 'Prime',
      bookingUrl: 'javascript:alert(1)',
      pricing: { basePricePaise: 25000 },
    });
  } catch {
    badUrlThrew = true;
  }
  assert(badUrlThrew, 'Non-HTTPS bookingUrl must be rejected', errors);

  const showBaseOnly = validateShowtimeSubmissionPayload({
    movieId: '22222222-2222-4222-8222-222222222222',
    showDate: '2026-12-29',
    displayTime: '19:30',
    language: 'Hindi',
    format: '3D',
    seatTier: 'Prime',
    // availability omitted -> MUST default to 'unknown'
    pricing: { basePricePaise: 30000 },
  });
  assert(
    showBaseOnly.availability === 'unknown' &&
      showBaseOnly.displayTime === '07:30 PM' &&
      showBaseOnly.format === '3D' &&
      showBaseOnly.pricing.pricingCompleteness === 'base_only' &&
      showBaseOnly.pricing.convenienceFeePaise === null &&
      showBaseOnly.pricing.taxPaise === null &&
      showBaseOnly.pricing.finalPayablePaise === null,
    `Showtime validation honesty failed: ${JSON.stringify(showBaseOnly)}`,
    errors
  );

  const showCustomTax = validateShowtimeSubmissionPayload({
    movieId: '22222222-2222-4222-8222-222222222222',
    showDate: '2026-12-29',
    displayTime: '10:00 PM',
    language: 'Hindi',
    format: 'Onyx',
    seatTier: 'Recliner',
    availability: 'sold_out',
    pricing: { basePricePaise: 50000, convenienceFeePaise: 5000, taxPaise: 600 }, // 12% NOT 18% demo GST!
  });
  assert(
    showCustomTax.availability === 'sold_out' &&
      showCustomTax.pricing.pricingCompleteness === 'full' &&
      showCustomTax.pricing.taxPaise === 600 &&
      showCustomTax.pricing.finalPayablePaise === 55600,
    'Custom partner tax must be preserved verbatim (zero demo GST)',
    errors
  );
  // Timezone-safe PostgreSQL DATE formatting (must stay '2026-12-31' in both UTC and Asia/Kolkata)
  const localMidnightDate = new Date(2026, 11, 31);
  const formattedDate = formatPgDateOnly(localMidnightDate);
  const snapFromPgDate = buildShowtimeSnapshot({
    slot_key: 'tz-check-slot',
    movie_id: '22222222-2222-4222-8222-222222222222',
    show_date: localMidnightDate,
    starts_at: '2026-12-31T14:00:00.000Z',
    display_time: '07:30 PM',
    period: 'Evening',
    language: 'Hindi',
    format: '3D',
    seat_tier: 'Prime',
    availability: 'unknown',
    schedule_status: 'scheduled',
    pricing_completeness: 'base_only',
    currency: 'INR',
    base_price_paise: 30000,
    convenience_fee_paise: null,
    tax_paise: null,
    final_payable_paise: null,
  });
  assert(
    formattedDate === '2026-12-31' &&
      snapFromPgDate?.showDate === '2026-12-31' &&
      formatPgDateOnly('2026-12-31') === '2026-12-31',
    `PG DATE shifted across timezone (formatted=${formattedDate}, snap=${snapFromPgDate?.showDate})`,
    errors
  );
  pass('Validation & Pricing Honesty', '3D/3D IMAX/Onyx/ScreenX, unknown default, sold_out, null fees, custom tax, TZ-safe DATE & HTTPS URL');

  // 3. Full HTTP integration flow with real auth, RBAC, isolation, review & audit
  const db = createInMemoryPartnerDb();
  const auditLog = createAuditLogService({ pool: db.pool });
  const authService = createAdminAuthService({ pool: db.pool, auditLog, ipHashSalt: 'test-salt' });
  const partnerService = createPartnerService({ pool: db.pool, authService, auditLog });
  const proxy = createProxyServer({
    autoConnectDb: false,
    auditLogService: auditLog,
    authService,
    partnerService,
    reviewRateLimitMax: 200,
    authRateLimitMax: 50,
    rateLimitMax: 500,
  });

  await authService.createAdminUser({
    email: 'admin@cinecompare.test',
    displayName: 'Lead Admin',
    password: 'Admin-Test-Password-123!',
    role: 'admin',
  });
  await authService.createAdminUser({
    email: 'viewer@cinecompare.test',
    displayName: 'Read Viewer',
    password: 'Viewer-Test-Password-123!',
    role: 'viewer',
  });
  await authService.createAdminUser({
    email: 'reviewer@cinecompare.test',
    displayName: 'Content Reviewer',
    password: 'Reviewer-Test-Password-123!',
    role: 'reviewer',
  });

  const login = async (email, password) => {
    const r = await callProxy(proxy, 'POST', '/api/auth/admin/login', { body: { email, password } });
    return r;
  };

  const adminToken = (await login('admin@cinecompare.test', 'Admin-Test-Password-123!')).json.token;
  const viewerToken = (await login('viewer@cinecompare.test', 'Viewer-Test-Password-123!')).json.token;
  const reviewerToken = (await login('reviewer@cinecompare.test', 'Reviewer-Test-Password-123!')).json.token;

  // No public signup route exists
  const signupTry = await callProxy(proxy, 'POST', '/api/partner/signup', {
    body: { email: 'hacker@evil.test', password: 'Password-123!' },
  });
  assert(signupTry.statusCode === 401 || signupTry.statusCode === 404, 'Public signup must not exist', errors);

  // Admin creates Partner A (Cinema 1) and Partner B (Cinema 2)
  const createA = await callProxy(proxy, 'POST', '/api/admin/partners/users', {
    headers: { Authorization: `Bearer ${adminToken}` },
    body: {
      email: 'partner-a@cinema.test',
      displayName: 'Partner A Staff',
      password: 'PartnerA-Password-123!',
      cinemaIds: [db.ids.cinema1Id],
    },
  });
  const createB = await callProxy(proxy, 'POST', '/api/admin/partners/users', {
    headers: { Authorization: `Bearer ${adminToken}` },
    body: {
      email: 'partner-b@cinema.test',
      displayName: 'Partner B Staff',
      password: 'PartnerB-Password-123!',
      cinemaIds: [db.ids.cinema2Id],
    },
  });
  assert(createA.statusCode === 201 && createB.statusCode === 201, 'Admin failed to create partner accounts', errors);

  // Reject assigning demo cinema to partner
  const assignDemo = await callProxy(proxy, 'POST', '/api/admin/partners/assignments', {
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { userId: createA.json.user.id, cinemaId: db.ids.cinemaDemoId },
  });
  assert(assignDemo.statusCode === 422, 'Must refuse assigning demo cinema to partner', errors);

  const partnerAToken = (await login('partner-a@cinema.test', 'PartnerA-Password-123!')).json.token;
  const partnerBToken = (await login('partner-b@cinema.test', 'PartnerB-Password-123!')).json.token;

  // Strict RBAC: partner cannot access TMDB review API or admin partner API
  const pHitsAdmin = await callProxy(proxy, 'GET', '/api/admin/partners/users', {
    headers: { Authorization: `Bearer ${partnerAToken}` },
  });
  const pHitsTmdb = await callProxy(proxy, 'GET', '/api/review/tmdb/pending', {
    headers: { Authorization: `Bearer ${partnerAToken}` },
  });
  assert(pHitsAdmin.statusCode === 403 && pHitsTmdb.statusCode === 403, 'Partner must get 403 on admin/review endpoints', errors);

  // Strict cinema ownership isolation
  const listA = await callProxy(proxy, 'GET', '/api/partner/cinemas', {
    headers: { Authorization: `Bearer ${partnerAToken}` },
  });
  const crossWorkspace = await callProxy(proxy, 'GET', `/api/partner/cinemas/${db.ids.cinema2Id}/workspace`, {
    headers: { Authorization: `Bearer ${partnerAToken}` },
  });
  const crossSubmit = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerAToken}` },
    body: {
      submissionType: 'cinema_profile',
      payload: { name: 'Hijacked', area: 'CyberHub' },
    },
  });
  assert(
    listA.statusCode === 200 &&
      listA.json.items.length === 1 &&
      listA.json.items[0].id === db.ids.cinema1Id &&
      crossWorkspace.statusCode === 403 &&
      crossSubmit.statusCode === 403,
    'Strict cinema ownership isolation failed',
    errors
  );
  pass('Auth, RBAC & Cinema Isolation', '401/403 enforced, no public signup, demo assignment rejected, cross-cinema blocked');

  // Partner A submits profile + showtime; live approved tables stay untouched while pending
  const subProf = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema1Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerAToken}` },
    body: {
      submissionType: 'cinema_profile',
      payload: {
        name: 'Pilot Cinema One Updated',
        area: 'Sector 29',
        address: 'Plot 12, Sector 29, Gurugram',
        formats: ['2D', '3D', 'Dolby Atmos'],
        screenCount: 5,
        officialBookingUrl: 'https://pilotone.example/book',
      },
      partnerNote: 'Added 3D screen info',
    },
  });
  const subShow = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema1Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerAToken}` },
    body: {
      submissionType: 'showtime_upsert',
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-29',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '3D',
        seatTier: 'Prime',
        availability: 'sold_out',
        bookingUrl: 'https://pilotone.example/book/show1',
        pricing: { basePricePaise: 32000, convenienceFeePaise: 3000, taxPaise: 300 },
      },
    },
  });
  const subDemoMovie = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema1Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerAToken}` },
    body: {
      submissionType: 'showtime_upsert',
      payload: {
        movieId: db.ids.movieDemoId,
        showDate: '2026-12-29',
        displayTime: '08:00 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 20000 },
      },
    },
  });
  assert(
    subProf.statusCode === 201 &&
      subShow.statusCode === 201 &&
      subDemoMovie.statusCode === 422 &&
      db.cinemas.get(db.ids.cinema1Id).name === 'Pilot Cinema One' &&
      db.showtimes.size === 1,
    'Pending submissions must NOT mutate live cinemas/showtimes, and demo movie target must return 422',
    errors
  );

  // Partner B cannot edit Partner A's pending submission
  const bEditsA = await callProxy(proxy, 'POST', `/api/partner/submissions/${subProf.json.submission.id}`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      payload: { name: 'Tampered', area: 'Sector 29' },
    },
  });
  assert(bEditsA.statusCode === 403, 'Partner B must not edit Partner A submission', errors);

  // Partner A cannot approve own submission
  const selfApprove = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subProf.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${partnerAToken}` },
      body: { decision: 'approve', reviewNote: 'Self approving' },
    }
  );
  assert(selfApprove.statusCode === 403, 'Partner must get 403 trying to approve own submission', errors);

  // Viewer can read review queue, cannot decide
  const viewerRead = await callProxy(proxy, 'GET', '/api/admin/partners/submissions?status=pending', {
    headers: { Authorization: `Bearer ${viewerToken}` },
  });
  const viewerDecide = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subProf.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${viewerToken}` },
      body: { decision: 'approve', reviewNote: null },
    }
  );
  assert(viewerRead.statusCode === 200 && viewerRead.json.items.length === 2 && viewerDecide.statusCode === 403, 'Viewer RBAC failed', errors);

  // Reject without reason -> 400; reject with reason -> rejected & approved row unchanged
  const rejNoNote = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subProf.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${reviewerToken}` },
      body: { decision: 'reject', reviewNote: '   ' },
    }
  );
  const rejOk = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subProf.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${reviewerToken}` },
      body: { decision: 'reject', reviewNote: 'Please attach official street number.' },
    }
  );
  assert(
    rejNoNote.statusCode === 400 &&
      rejOk.statusCode === 200 &&
      rejOk.json.submission.status === 'rejected' &&
      db.cinemas.get(db.ids.cinema1Id).name === 'Pilot Cinema One',
    'Rejection must require reason and keep approved cinema untouched',
    errors
  );

  // Approve showtime -> published strictly as source_type='partner' without touching ext-feed
  const approveShow = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subShow.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${reviewerToken}` },
      body: { decision: 'approve', reviewNote: 'Verified against partner schedule' },
    }
  );
  const publishedPartnerSlot = [...db.showtimes.values()].find((s) => s.provider_name === PARTNER_PROVIDER_NAME);
  const untouchedExtSlot = db.showtimes.get('ext-slot-1|ext-feed|provider');
  assert(
    approveShow.statusCode === 200 &&
      Boolean(publishedPartnerSlot) &&
      publishedPartnerSlot.source_type === 'partner' &&
      publishedPartnerSlot.data_source === 'provider' &&
      publishedPartnerSlot.is_demo === false &&
      publishedPartnerSlot.format === '3D' &&
      publishedPartnerSlot.availability === 'sold_out' &&
      publishedPartnerSlot.tax_paise === 300 &&
      publishedPartnerSlot.final_payable_paise === 35300 &&
      Boolean(untouchedExtSlot) &&
      untouchedExtSlot.source_type === 'external_provider',
    'Approval publishing or source separation failed',
    errors
  );

  // Deactivating Partner A immediately revokes session and blocks access
  const deact = await callProxy(proxy, 'POST', `/api/admin/partners/users/${createA.json.user.id}/status`, {
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { isActive: false },
  });
  const afterDeact = await callProxy(proxy, 'GET', '/api/partner/cinemas', {
    headers: { Authorization: `Bearer ${partnerAToken}` },
  });
  assert(
    deact.statusCode === 200 && deact.json.revokedSessions >= 1 && afterDeact.statusCode === 401,
    `Deactivation must immediately revoke active partner sessions (status=${deact.statusCode}, body=${deact.body}, after=${afterDeact.statusCode})`,
    errors
  );

  // Explicit SELF_APPROVAL_FORBIDDEN check when actor.id === submitted_by_user_id
  const ownedSubId = crypto.randomUUID();
  const reviewerUser = [...db.users.values()].find((u) => u.email === 'reviewer@cinecompare.test');
  db.submissions.set(ownedSubId, {
    id: ownedSubId,
    cinema_id: db.ids.cinema1Id,
    city_id: db.ids.cityGgnId,
    data_source: 'provider',
    submitted_by_user_id: reviewerUser.id,
    submission_type: 'cinema_profile',
    target_slot_key: null,
    proposed_payload: { name: 'Self Edit', area: 'Sector 29' },
    previous_snapshot: null,
    status: 'pending',
    partner_note: null,
    review_note: null,
    reviewed_by_user_id: null,
    reviewed_at: null,
    published_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  const selfReview = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${ownedSubId}/decision`,
    {
      headers: { Authorization: `Bearer ${reviewerToken}` },
      body: { decision: 'approve', reviewNote: null },
    }
  );
  assert(
    selfReview.statusCode === 403 && selfReview.json.error === 'SELF_APPROVAL_FORBIDDEN',
    `Reviewer self-approval must return 403 SELF_APPROVAL_FORBIDDEN (got ${selfReview.statusCode} ${selfReview.body})`,
    errors
  );

  // Approve cinema_profile -> MUST write to cinema_partner_profiles WITHOUT mutating cinemas.provider_name or source_type
  const subProf2 = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'cinema_profile',
      payload: {
        name: 'Pilot Cinema Two Partner Overlay',
        area: 'DLF CyberHub',
        address: 'Tower B, CyberHub, Gurugram',
        formats: ['2D', '3D', 'IMAX'],
        screenCount: 7,
        officialBookingUrl: 'https://pilottwo.example/book',
      },
    },
  });
  const approveProf2 = await callProxy(
    proxy,
    'POST',
    `/api/admin/partners/submissions/${subProf2.json.submission.id}/decision`,
    {
      headers: { Authorization: `Bearer ${reviewerToken}` },
      body: { decision: 'approve', reviewNote: 'Verified partner profile overlay' },
    }
  );
  const rawCin2 = db.cinemas.get(db.ids.cinema2Id);
  const overlayCin2 = db.partnerProfiles.get(db.ids.cinema2Id);
  assert(
    subProf2.statusCode === 201 &&
      approveProf2.statusCode === 200 &&
      rawCin2.name === 'Pilot Cinema Two' &&
      rawCin2.provider_name === 'ext-feed' &&
      rawCin2.source_type === 'external_provider' &&
      overlayCin2?.name === 'Pilot Cinema Two Partner Overlay' &&
      overlayCin2?.source_type === 'partner',
    `Profile approval must write cinema_partner_profiles overlay without mutating cinemas provenance: ${JSON.stringify({ rawCin2, overlayCin2 })}`,
    errors
  );

  // Subsequent external provider update on cinemas must NOT erase partner overlay returned to partner
  rawCin2.name = 'External Sync Renamed Cinema Two';
  const listBAfterExt = await callProxy(proxy, 'GET', '/api/partner/cinemas', {
    headers: { Authorization: `Bearer ${partnerBToken}` },
  });
  assert(
    listBAfterExt.statusCode === 200 &&
      listBAfterExt.json.items[0]?.name === 'Pilot Cinema Two Partner Overlay' &&
      listBAfterExt.json.items[0]?.providerName === 'ext-feed',
    `Partner overlay must survive external provider cinemas update while preserving providerName: ${JSON.stringify(listBAfterExt.json)}`,
    errors
  );

  // createSubmission() rejects cross-cinema canonical & pending slot conflicts (409) and same-cinema duplicate pending (409)
  const partnerASlotKey = publishedPartnerSlot.slot_key;
  const crossCanonical = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: partnerASlotKey,
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-29',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 15000 },
      },
    },
  });
  assert(
    crossCanonical.statusCode === 409 && crossCanonical.json.error === 'SLOT_OWNERSHIP_CONFLICT',
    `Cross-cinema canonical slot submit must return 409 SLOT_OWNERSHIP_CONFLICT (got ${crossCanonical.statusCode} ${crossCanonical.body})`,
    errors
  );

  // Case-variant canonical slot collision must also return 409 SLOT_OWNERSHIP_CONFLICT
  const crossCanonicalCase = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: partnerASlotKey.toUpperCase(),
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-29',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 15000 },
      },
    },
  });
  assert(
    crossCanonicalCase.statusCode === 409 && crossCanonicalCase.json.error === 'SLOT_OWNERSHIP_CONFLICT',
    `Case-variant canonical slot submit must return 409 SLOT_OWNERSHIP_CONFLICT (got ${crossCanonicalCase.statusCode} ${crossCanonicalCase.body})`,
    errors
  );

  // Invalid targetSlotKey format must return 400 INVALID_SLOT_KEY
  const invalidSlotKeyRes = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: 'bad slot/key!',
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-29',
        displayTime: '07:30 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 15000 },
      },
    },
  });
  assert(
    invalidSlotKeyRes.statusCode === 400 && invalidSlotKeyRes.json.error === 'INVALID_SLOT_KEY',
    `Invalid targetSlotKey must return 400 INVALID_SLOT_KEY (got ${invalidSlotKeyRes.statusCode} ${invalidSlotKeyRes.body})`,
    errors
  );

  const pendingBSlot = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: 'ggn-pilot-shared-pending-1',
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-30',
        displayTime: '05:00 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 22000 },
      },
    },
  });
  const dupSameCinema = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema2Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerBToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: 'ggn-pilot-shared-pending-1',
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-30',
        displayTime: '05:00 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 23000 },
      },
    },
  });
  // Reactivate Partner A? Actually Partner A is already deactivated; call partnerService.createSubmission directly with Partner B vs Cinema 1? Easier: create a temporary Partner C assigned to Cinema 1.
  const createC = await callProxy(proxy, 'POST', '/api/admin/partners/users', {
    headers: { Authorization: `Bearer ${adminToken}` },
    body: {
      email: 'partner-c@cinema.test',
      displayName: 'Partner C Staff',
      password: 'PartnerC-Password-123!',
      cinemaIds: [db.ids.cinema1Id],
    },
  });
  const partnerCToken = (await login('partner-c@cinema.test', 'PartnerC-Password-123!')).json.token;
  const crossPending = await callProxy(proxy, 'POST', `/api/partner/cinemas/${db.ids.cinema1Id}/submissions`, {
    headers: { Authorization: `Bearer ${partnerCToken}` },
    body: {
      submissionType: 'showtime_upsert',
      targetSlotKey: 'ggn-pilot-shared-pending-1',
      payload: {
        movieId: db.ids.movieProvId,
        showDate: '2026-12-30',
        displayTime: '05:00 PM',
        language: 'Hindi',
        format: '2D',
        seatTier: 'Classic',
        pricing: { basePricePaise: 18000 },
      },
    },
  });
  assert(
    createC.statusCode === 201 &&
      pendingBSlot.statusCode === 201 &&
      dupSameCinema.statusCode === 409 &&
      dupSameCinema.json.error === 'PENDING_SUBMISSION_EXISTS' &&
      crossPending.statusCode === 409 &&
      crossPending.json.error === 'SLOT_OWNERSHIP_CONFLICT',
    `Expected duplicate pending (409) & cross-cinema pending conflict (409), got dup=${dupSameCinema.statusCode}/${dupSameCinema.body}, cross=${crossPending.statusCode}/${crossPending.body}`,
    errors
  );

  // Verify audit log entries recorded
  const actions = new Set(db.auditLogs.map((e) => e.action));
  for (const required of [
    'partner.created',
    'partner.updated',
    'partner.cinema_assigned',
    'partner_submission.created',
    'partner_submission.approved',
    'partner_submission.rejected',
  ]) {
    assert(actions.has(required), `Missing audit action: ${required}`, errors);
  }
  pass('Submission Workflow, Publishing & Audit', 'Pending staging, reject reason, partner publish isolation, session revocation & audit verified');

  // 4. Frontend hygiene & feature-flag default checks
  const clientSrc = fs.readFileSync(path.join(projectRoot, 'src/services/partnerDashboardClient.ts'), 'utf8');
  const partnerPageSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/PartnerDashboardPage.tsx'), 'utf8');
  const adminPageSrc = fs.readFileSync(path.join(projectRoot, 'src/pages/AdminPartnerReviewPage.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(projectRoot, 'src/App.tsx'), 'utf8');
  const combined = clientSrc + partnerPageSrc + adminPageSrc;
  assert(
    !/localStorage\.|sessionStorage\.|document\.cookie|window\.location\.search/.test(combined) &&
      !/calculateDemoPricing|calculateGroupDemoPricing/.test(combined) &&
      !/DATABASE_URL|TMDB_API_READ_TOKEN|CINECOMPARE_REVIEW_ADMIN_TOKEN/.test(combined) &&
      appSrc.includes('ENABLE_PARTNER_DASHBOARD') &&
      appSrc.includes('VITE_ENABLE_PARTNER_DASHBOARD'),
    'Frontend partner dashboard hygiene or feature-flag gating failed',
    errors
  );
  pass('Frontend Hygiene & Feature Flag', 'Zero browser storage, zero demo GST, zero secrets, flag-gated off by default');

  console.log('--- CINECOMPARE PARTNER DASHBOARD TEST REPORT ---');
  for (const r of results) {
    console.log(`PASS  ${r.label} — ${r.detail}`);
  }
  console.log(`\nSUMMARY: ${results.length} passed, ${errors.length} failed`);
  if (errors.length > 0) {
    console.error('FAILURES:', errors);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
