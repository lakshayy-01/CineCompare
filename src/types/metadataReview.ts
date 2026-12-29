/**
 * Types matching the Stage A manual metadata review API (`/api/review/tmdb/*`)
 * and `server/providers/tmdb/matching.mjs`.
 * Strictly scoped to external metadata review — never includes demo movies,
 * cinema showtimes, ticket prices, seat availability, or booking data.
 */

export type ReviewStatus = 'approved' | 'rejected';

export type ReviewHistoryFilter = 'all' | ReviewStatus;

export type ReviewDecision = 'approve' | 'reject';

export interface MetadataGenreObject {
  id?: number;
  name?: string;
}

export interface PendingReviewItem {
  provider_name: string;
  external_id: string;
  title: string;
  release_date: string | null;
  original_language: string | null;
  overview: string | null;
  genres: Array<string | MetadataGenreObject> | null;
  poster_path: string | null;
  backdrop_path: string | null;
  attribution_text: string | null;
  attribution_url: string | null;
  fetched_at: string;
  raw_format: Record<string, unknown> | null;
  review_status: ReviewStatus | null;
  review_note: string | null;
  reviewed_at: string | null;
}

export interface CanonicalProviderMovie {
  id: string;
  movie_key: string;
  slug: string;
  title: string;
  release_date: string | null;
  primary_language: string | null;
  certification: string | null;
  duration_minutes: number | null;
  release_status: string | null;
  provider_name: string | null;
}

export interface ReviewHistoryItem {
  provider_name: string;
  external_id: string;
  canonical_movie_id: string | null;
  review_status: ReviewStatus;
  review_note: string | null;
  reviewed_at: string;
  metadata_title: string;
  metadata_release_date: string | null;
  metadata_original_language: string | null;
  canonical_movie_key: string | null;
  canonical_slug: string | null;
  canonical_title: string | null;
}

export interface ReviewDecisionRequest {
  providerName?: string;
  externalId: string;
  decision: ReviewDecision;
  canonicalMovieId: string | null;
  reviewNote: string | null;
}

export interface ReviewDecisionResult {
  provider_name: string;
  external_id: string;
  canonical_movie_id: string | null;
  review_status: ReviewStatus;
  review_note: string | null;
  reviewed_at: string;
}

export interface PendingReviewsResponse {
  items: PendingReviewItem[];
  targetTable: string;
  requiresManualReview: boolean;
  isDemo: false;
}

export interface CanonicalMoviesResponse {
  items: CanonicalProviderMovie[];
  dataSource: 'provider';
  isDemo: false;
}

export interface ReviewHistoryResponse {
  items: ReviewHistoryItem[];
  status: ReviewHistoryFilter;
  targetTable: string;
  isDemo: false;
}

export interface ReviewDecisionResponse {
  review: ReviewDecisionResult;
  targetTable: string;
  mutatesCanonicalMovies: false;
  isDemo: false;
}

export type ReviewErrorBody = {
  error?: string;
  message?: string;
};

export type AdminRole = 'viewer' | 'reviewer' | 'admin' | 'cinema_partner';

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
}

export interface AdminSessionState {
  token: string;
  user: AdminUser;
  expiresAt: string;
  idleTimeoutSeconds?: number;
}

export interface AdminLoginRequest {
  email: string;
  password: string;
}

export interface AdminLoginResponse {
  token: string;
  expiresAt: string;
  idleTimeoutSeconds: number;
  user: AdminUser;
}

export interface AdminSessionInfoResponse {
  user: AdminUser;
  session: {
    id: string;
    expiresAt: string;
  };
}

export interface AdminLogoutResponse {
  loggedOut: boolean;
}

export interface RevokeSessionsResponse {
  revokedCount: number;
  targetUserId: string;
}

export interface AuditLogEntry {
  id: string;
  actor_user_id: string | null;
  actor_email: string;
  actor_role: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogsResponse {
  items: AuditLogEntry[];
  isDemo: false;
}
