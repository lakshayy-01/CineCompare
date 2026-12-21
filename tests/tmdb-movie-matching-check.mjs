import { createTmdbMovieMatchReview } from '../server/providers/tmdb/matching.mjs';

const calls = [];
const pool = {
  async query(sql, params = []) {
    calls.push({ sql, params });
    return { rows: [{ provider_name: 'tmdb', external_id: '123', title: 'Example' }] };
  },
  async connect() {
    return {
      async query(sql, params = []) {
        calls.push({ sql, params });
        if (/SELECT provider_name, external_id/.test(sql)) {
          return { rows: [{ provider_name: 'tmdb', external_id: '123' }] };
        }
        if (/SELECT id FROM movies/.test(sql)) {
          return { rows: [{ id: params[0] }] };
        }
        if (/INSERT INTO provider_movie_match_reviews/.test(sql)) {
          return { rows: [{ provider_name: params[0], external_id: params[1], canonical_movie_id: params[2], review_status: params[3] }] };
        }
        return { rows: [] };
      },
      release() { calls.push({ sql: 'RELEASE' }); },
    };
  },
};

const matching = createTmdbMovieMatchReview({ pool });
const pending = await matching.listPending({ limit: 20 });
if (pending.length !== 1 || !calls.some((c) => /LEFT JOIN provider_movie_match_reviews/.test(c.sql))) {
  throw new Error('Expected unmatched/rejected provider metadata review queue.');
}
const approved = await matching.reviewMovie({
  externalId: '123', decision: 'approve', canonicalMovieId: 'provider-movie-1',
});
if (approved.review_status !== 'approved' || approved.canonical_movie_id !== 'provider-movie-1') {
  throw new Error('Expected an explicitly approved provider movie mapping.');
}
if (!calls.some((c) => /data_source = 'provider'/.test(c.sql))) {
  throw new Error('Canonical match target must be provider-sourced.');
}
if (!calls.some((c) => c.sql === 'COMMIT') || !calls.some((c) => c.sql === 'RELEASE')) {
  throw new Error('Expected transactional review and client release.');
}
if (calls.some((c) => /INSERT INTO movies|UPDATE movies|INSERT INTO showtimes|UPDATE showtimes/i.test(c.sql))) {
  throw new Error('Matching reviews must not create or mutate canonical movies or showtimes.');
}

let invalidTargetRejected = false;
try {
  await matching.reviewMovie({ externalId: '123', decision: 'approve' });
} catch {
  invalidTargetRejected = true;
}
if (!invalidTargetRejected) throw new Error('Approval without an explicit canonical target must fail.');

let demoTargetRejected = false;
const demoPool = {
  async connect() {
    return {
      async query(sql) {
        if (/SELECT provider_name, external_id/.test(sql)) return { rows: [{ external_id: '123' }] };
        if (/SELECT id FROM movies/.test(sql)) return { rows: [] };
        return { rows: [] };
      },
      release() {},
    };
  },
};
try {
  await createTmdbMovieMatchReview({ pool: demoPool }).reviewMovie({
    externalId: '123', decision: 'approve', canonicalMovieId: 'demo-movie',
  });
} catch {
  demoTargetRejected = true;
}
if (!demoTargetRejected) throw new Error('Demo-sourced movie must never be accepted as a canonical target.');

console.log('[tmdb-movie-matching-check] PASS (manual-only, provider-only targets, transactional review)');
