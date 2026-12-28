import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  LogOut,
  RefreshCw,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { SectionHeader } from '../components/ui/SectionHeader';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { SourceAttribution } from '../components/ui/SourceAttribution';
import { isAbortError } from '../services/cinemaAdapter';
import {
  AdminAuthApiError,
  loginAdmin,
  logoutAdmin,
  revokeAdminSessions,
} from '../services/adminAuthClient';
import {
  fetchAuditLogs,
  fetchCanonicalProviderMovies,
  fetchPendingReviews,
  fetchReviewHistory,
  MetadataReviewApiError,
  submitReviewDecision,
} from '../services/metadataReviewClient';
import type {
  AdminRole,
  AdminSessionState,
  AuditLogEntry,
  CanonicalProviderMovie,
  MetadataGenreObject,
  PendingReviewItem,
  ReviewHistoryFilter,
  ReviewHistoryItem,
} from '../types/metadataReview';

type ActiveTab = 'pending' | 'approved' | 'rejected' | 'all' | 'audit';

const BASE_TABS: Array<{ id: ActiveTab; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All History' },
];

const AUDIT_ACTION_OPTIONS = [
  { value: '', label: 'All actions' },
  { value: 'auth.login_succeeded', label: 'Login succeeded' },
  { value: 'auth.login_failed', label: 'Login failed' },
  { value: 'auth.logout', label: 'Logout' },
  { value: 'auth.session_revoked', label: 'Session revoked' },
  { value: 'review.approved', label: 'Review approved' },
  { value: 'review.rejected', label: 'Review rejected' },
  { value: 'user.created', label: 'User created' },
  { value: 'user.updated', label: 'User updated' },
];

function roleBadgeClasses(role: AdminRole): string {
  if (role === 'admin') return 'border-[#D4AF5F]/55 bg-[#D4AF5F]/15 text-[#F0D59B]';
  if (role === 'reviewer') return 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200';
  return 'border-sky-400/40 bg-sky-500/10 text-sky-200';
}

function formatGenres(genres: Array<string | MetadataGenreObject> | null): string {
  if (!Array.isArray(genres) || genres.length === 0) return 'Not provided';
  const labels = genres
    .map((entry) => (typeof entry === 'string' ? entry.trim() : entry?.name?.trim() ?? ''))
    .filter(Boolean);
  return labels.length > 0 ? labels.join(', ') : 'Not provided';
}

function formatDate(value: string | null | undefined): string {
  if (!value) return 'Not provided';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleDateString('en-IN', { dateStyle: 'medium' });
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'Not provided';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function getRawFormatLabel(
  rawFormat: Record<string, unknown> | null,
  key: 'certification' | 'durationMinutes' | 'primaryLanguage'
): string | null {
  if (!rawFormat) return null;
  const val = rawFormat[key];
  if (key === 'durationMinutes') {
    return typeof val === 'number' && Number.isInteger(val) && val > 0 ? `${val} min` : null;
  }
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

/**
 * Internal feature-flagged manual metadata review dashboard (`VITE_ENABLE_METADATA_REVIEW=true`).
 * - Authenticates via Stage D1 `POST /api/auth/admin/login` (individual identities + RBAC).
 * - Holds the opaque session token strictly in React memory (never persisted to storage/URL).
 * - Enforces viewer/reviewer/admin controls in UI while relying on backend authorization.
 * - Never writes unreviewed matches into canonical movies or mutates showtimes/prices.
 */
export function MetadataReviewPage() {
  const [session, setSession] = useState<AdminSessionState | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('pending');

  const [pendingItems, setPendingItems] = useState<PendingReviewItem[]>([]);
  const [historyItems, setHistoryItems] = useState<ReviewHistoryItem[]>([]);
  const [auditItems, setAuditItems] = useState<AuditLogEntry[]>([]);
  const [canonicalMovies, setCanonicalMovies] = useState<CanonicalProviderMovie[]>([]);

  const [selectedExternalId, setSelectedExternalId] = useState<string | null>(null);
  const [selectedCanonicalId, setSelectedCanonicalId] = useState<string | null>(null);
  const [canonicalQuery, setCanonicalQuery] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditEmailFilter, setAuditEmailFilter] = useState('');
  const [revokeUserIdInput, setRevokeUserIdInput] = useState('');
  const [revokingSessions, setRevokingSessions] = useState(false);

  const [loadingList, setLoadingList] = useState(false);
  const [loadingCanonical, setLoadingCanonical] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [listError, setListError] = useState<MetadataReviewApiError | null>(null);
  const [canonicalError, setCanonicalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);
  const canonicalAbortRef = useRef<AbortController | null>(null);

  const canDecide = session?.user.role === 'reviewer' || session?.user.role === 'admin';
  const isAdmin = session?.user.role === 'admin';

  const tabs = isAdmin ? [...BASE_TABS, { id: 'audit' as ActiveTab, label: 'Audit Logs' }] : BASE_TABS;

  const clearSessionState = useCallback((reason?: string) => {
    listAbortRef.current?.abort();
    canonicalAbortRef.current?.abort();
    setSession(null);
    setPasswordInput('');
    setActiveTab('pending');
    setPendingItems([]);
    setHistoryItems([]);
    setAuditItems([]);
    setCanonicalMovies([]);
    setSelectedExternalId(null);
    setSelectedCanonicalId(null);
    setReviewNote('');
    setCanonicalQuery('');
    setAuditActionFilter('');
    setAuditEmailFilter('');
    setRevokeUserIdInput('');
    setCanonicalError(null);
    setActionSuccess(null);
    setListError(null);
    setActionError(null);
    setLoginError(reason ?? null);
  }, []);

  const handleApiError = useCallback(
    (err: unknown, target: 'list' | 'canonical' | 'action') => {
      if (isAbortError(err)) return;

      if (err instanceof AdminAuthApiError) {
        if (err.isUnauthorized) {
          clearSessionState(
            err.isSessionExpired
              ? 'Your session has expired. Please sign in again.'
              : 'Your session is invalid or was revoked. Please sign in again.'
          );
          return;
        }
        if (target === 'action') setActionError(`${err.message} (${err.code})`);
        return;
      }

      const apiErr =
        err instanceof MetadataReviewApiError
          ? err
          : new MetadataReviewApiError({
              status: 0,
              code: 'UNKNOWN_ERROR',
              message: 'Unexpected error communicating with the review API.',
            });

      if (apiErr.isUnauthorized) {
        clearSessionState(
          apiErr.code === 'SESSION_EXPIRED'
            ? 'Your session has expired. Please sign in again.'
            : 'Session rejected (HTTP 401). Please sign in again.'
        );
        return;
      }
      if (target === 'list') setListError(apiErr);
      if (target === 'canonical') setCanonicalError(`${apiErr.message} (${apiErr.code})`);
      if (target === 'action') setActionError(`${apiErr.message} (${apiErr.code})`);
    },
    [clearSessionState]
  );

  const loadTabData = useCallback(
    async (
      tab: ActiveTab,
      token: string,
      opts?: { actionFilter?: string; emailFilter?: string }
    ) => {
      if (!token) return;
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;

      setLoadingList(true);
      setListError(null);

      try {
        if (tab === 'pending') {
          const res = await fetchPendingReviews({ token, limit: 50, signal: controller.signal });
          if (listAbortRef.current !== controller) return;
          setPendingItems(res.items);
          setSelectedExternalId((prev) =>
            prev && res.items.some((item) => item.external_id === prev)
              ? prev
              : res.items[0]?.external_id ?? null
          );
        } else if (tab === 'audit') {
          const res = await fetchAuditLogs({
            token,
            action: opts?.actionFilter ?? '',
            actorEmail: opts?.emailFilter ?? '',
            limit: 50,
            signal: controller.signal,
          });
          if (listAbortRef.current !== controller) return;
          setAuditItems(res.items);
        } else {
          const status: ReviewHistoryFilter = tab;
          const res = await fetchReviewHistory({
            token,
            status,
            limit: 50,
            signal: controller.signal,
          });
          if (listAbortRef.current !== controller) return;
          setHistoryItems(res.items);
        }
      } catch (err) {
        if (listAbortRef.current === controller) handleApiError(err, 'list');
      } finally {
        if (listAbortRef.current === controller) setLoadingList(false);
      }
    },
    [handleApiError]
  );

  const loadCanonicalMovies = useCallback(
    async (query: string, token: string) => {
      if (!token) return;
      canonicalAbortRef.current?.abort();
      const controller = new AbortController();
      canonicalAbortRef.current = controller;

      setLoadingCanonical(true);
      setCanonicalError(null);

      try {
        const res = await fetchCanonicalProviderMovies({
          token,
          query,
          limit: 25,
          signal: controller.signal,
        });
        if (canonicalAbortRef.current !== controller) return;
        setCanonicalMovies(res.items);
      } catch (err) {
        if (canonicalAbortRef.current === controller) handleApiError(err, 'canonical');
      } finally {
        if (canonicalAbortRef.current === controller) setLoadingCanonical(false);
      }
    },
    [handleApiError]
  );

  useEffect(() => {
    if (!session) return;
    void loadTabData(activeTab, session.token, {
      actionFilter: auditActionFilter,
      emailFilter: auditEmailFilter,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.token, activeTab, loadTabData]);

  useEffect(() => {
    if (!session || activeTab !== 'pending') return;
    void loadCanonicalMovies('', session.token);
  }, [session?.token, activeTab, loadCanonicalMovies]);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      canonicalAbortRef.current?.abort();
    };
  }, []);

  const selectedPending =
    pendingItems.find((item) => item.external_id === selectedExternalId) ?? null;

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setActionError(null);
    setActionSuccess(null);
    setLoggingIn(true);

    const password = passwordInput;
    try {
      const res = await loginAdmin({
        credentials: { email: emailInput, password },
      });
      setPasswordInput('');
      setEmailInput('');
      setSession({
        token: res.token,
        user: res.user,
        expiresAt: res.expiresAt,
        idleTimeoutSeconds: res.idleTimeoutSeconds,
      });
      setActiveTab('pending');
    } catch (err) {
      setPasswordInput('');
      if (err instanceof AdminAuthApiError) {
        const retrySuffix =
          err.status === 429 && err.retryAfterSeconds
            ? ` Retry in ${err.retryAfterSeconds}s.`
            : '';
        setLoginError(`${err.message}${retrySuffix} (${err.code})`);
      } else {
        setLoginError('Unable to sign in. Please try again.');
      }
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (!session) return;
    setLoggingOut(true);
    const currentToken = session.token;
    try {
      await logoutAdmin({ token: currentToken });
    } catch {
      // Clear local in-memory session regardless of server logout failure / expiry.
    } finally {
      setLoggingOut(false);
      clearSessionState();
    }
  };

  const handleRevokeSessions = async (targetUserId: string | null) => {
    if (!session) return;
    setActionError(null);
    setActionSuccess(null);
    setRevokingSessions(true);

    try {
      const res = await revokeAdminSessions({
        token: session.token,
        userId: targetUserId,
      });
      if (targetUserId === null || targetUserId === session.user.id) {
        clearSessionState(`Revoked ${res.revokedCount} active session(s). Please sign in again.`);
        return;
      }
      setRevokeUserIdInput('');
      setActionSuccess(
        `Revoked ${res.revokedCount} active session(s) for user ${res.targetUserId}.`
      );
      if (activeTab === 'audit') {
        await loadTabData('audit', session.token, {
          actionFilter: auditActionFilter,
          emailFilter: auditEmailFilter,
        });
      }
    } catch (err) {
      handleApiError(err, 'action');
    } finally {
      setRevokingSessions(false);
    }
  };

  const handleCanonicalSearch = (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    void loadCanonicalMovies(canonicalQuery, session.token);
  };

  const handleAuditFilterSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!session || !isAdmin) return;
    void loadTabData('audit', session.token, {
      actionFilter: auditActionFilter,
      emailFilter: auditEmailFilter,
    });
  };

  const handleDecision = async (decision: 'approve' | 'reject') => {
    if (!session || !selectedPending || !canDecide) return;
    setActionError(null);
    setActionSuccess(null);

    if (decision === 'approve' && !selectedCanonicalId) {
      setActionError('Select a provider canonical movie before approving a match.');
      return;
    }

    setSubmitting(true);
    try {
      const noteValue = reviewNote.trim() ? reviewNote.trim() : null;
      const res = await submitReviewDecision({
        token: session.token,
        payload: {
          providerName: selectedPending.provider_name,
          externalId: selectedPending.external_id,
          decision,
          canonicalMovieId: decision === 'approve' ? selectedCanonicalId : null,
          reviewNote: noteValue,
        },
      });
      setActionSuccess(
        `Saved "${res.review.review_status}" decision for external ID ${res.review.external_id}. Canonical movies, showtimes, and prices were not mutated.`
      );
      setReviewNote('');
      setSelectedCanonicalId(null);
      await loadTabData('pending', session.token);
    } catch (err) {
      handleApiError(err, 'action');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageTransition>
      <section className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8">
        <SectionHeader
          eyebrow="Internal Admin Console"
          title="Manual Metadata Review Dashboard"
          description="Role-gated human review between isolated provider_movie_metadata and provider-sourced canonical movies. Demo listings, showtimes, and prices are never modified."
          action={
            session ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void loadTabData(activeTab, session.token, {
                      actionFilter: auditActionFilter,
                      emailFilter: auditEmailFilter,
                    })
                  }
                  disabled={loadingList}
                  className="inline-flex items-center gap-2 rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-4 py-2 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-medium text-[#D2D8E6] transition hover:border-red-400/40 hover:text-red-200 disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {loggingOut ? 'Signing out...' : 'Sign Out'}
                </button>
              </div>
            ) : undefined
          }
        />

        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/[0.07] px-4 py-3 text-xs leading-relaxed text-[#F3DFB4]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <p>
            <strong>Internal Prototype Security:</strong> Session tokens stay strictly in React
            page memory and are cleared on refresh or sign-out. Nothing is written to{' '}
            <code>localStorage</code>, <code>sessionStorage</code>, cookies, or URLs. Use managed
            OIDC/SSO with MFA behind VPN/Zero Trust before any public exposure.
          </p>
        </div>

        {/* Email / Password Login View */}
        {!session && (
          <div className="mx-auto mt-10 max-w-lg rounded-3xl border border-white/10 bg-[#0B1020]/90 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.5)]">
            <div className="flex items-center gap-2.5 text-[#F0D59B]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              <h2 className="font-display text-xl font-semibold text-[#F5F6FA]">
                Admin / Reviewer Sign In
              </h2>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#A4ADC2]">
              Sign in with your provisioned reviewer account to access the manual review queue.
              Static bearer tokens are deprecated and no longer accepted.
            </p>
            {loginError && (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
              >
                {loginError}
              </p>
            )}
            <form onSubmit={(e) => void handleLogin(e)} className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="admin-email"
                  className="block text-xs font-medium text-[#CBD3E6]"
                >
                  Email Address
                </label>
                <input
                  id="admin-email"
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  autoComplete="username"
                  required
                  placeholder="reviewer@example.com"
                  className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#060913] px-3.5 py-2.5 text-sm text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="admin-password"
                  className="block text-xs font-medium text-[#CBD3E6]"
                >
                  Password
                </label>
                <input
                  id="admin-password"
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  autoComplete="current-password"
                  required
                  placeholder="Minimum 12 characters"
                  className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#060913] px-3.5 py-2.5 text-sm text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={loggingIn}
                className="bg-gold-gradient w-full rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12] transition hover:opacity-95 disabled:opacity-50"
              >
                {loggingIn ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          </div>
        )}

        {/* Authenticated Dashboard */}
        {session && (
          <div className="mt-8 space-y-6">
            {/* Logged-in Identity & Role Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#0B1020]/80 px-5 py-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <UserCheck className="h-4 w-4 text-[#D4AF5F]" aria-hidden="true" />
                <div>
                  <span className="font-semibold text-[#F5F6FA]">{session.user.displayName}</span>
                  <span className="ml-2 text-[#9AA5BD]">{session.user.email}</span>
                </div>
                <span
                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${roleBadgeClasses(session.user.role)}`}
                >
                  {session.user.role}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#9AA5BD]">
                <span>Expires: {formatDateTime(session.expiresAt)}</span>
                <button
                  type="button"
                  onClick={() => void handleRevokeSessions(null)}
                  disabled={revokingSessions}
                  className="underline decoration-white/25 underline-offset-2 transition hover:text-[#F0D59B] disabled:opacity-50"
                >
                  Revoke all my sessions
                </button>
              </div>
            </div>

            {/* Read-only notice for Viewer role */}
            {!canDecide && (
              <div className="flex items-center gap-2 rounded-2xl border border-sky-400/25 bg-sky-500/[0.08] px-4 py-2.5 text-xs text-sky-200">
                <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Read-only <strong>viewer</strong> access: you can inspect pending metadata and
                  review history, but cannot approve or reject matches.
                </span>
              </div>
            )}

            {/* Tabs */}
            <div
              role="tablist"
              aria-label="Review queue tabs"
              className="flex flex-wrap gap-2 border-b border-white/10 pb-3"
            >
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      setActiveTab(tab.id);
                      setActionError(null);
                      setActionSuccess(null);
                    }}
                    className={`rounded-full px-4 py-2 text-xs font-semibold transition ${
                      isActive
                        ? 'bg-gold-gradient text-[#080A12]'
                        : 'border border-white/10 bg-white/[0.03] text-[#B8C0D4] hover:border-[#D4AF5F]/40 hover:text-[#F5F6FA]'
                    }`}
                  >
                    {tab.id === 'audit' && (
                      <ScrollText className="mr-1.5 inline h-3.5 w-3.5 align-text-bottom" />
                    )}
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {actionSuccess && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionSuccess}</span>
              </div>
            )}

            {actionError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-xs text-red-200"
              >
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionError}</span>
              </div>
            )}

            {loadingList && (
              <div className="space-y-4">
                <SkeletonComparisonRow />
                <SkeletonComparisonRow />
              </div>
            )}

            {!loadingList && listError && (
              <DataErrorState
                title={
                  listError.isUnconfigured
                    ? 'Manual review API is not configured'
                    : 'Unable to load review records'
                }
                message={`${listError.message} (HTTP ${listError.status || 'network'} · ${listError.code})`}
                onRetry={() =>
                  void loadTabData(activeTab, session.token, {
                    actionFilter: auditActionFilter,
                    emailFilter: auditEmailFilter,
                  })
                }
              />
            )}

            {/* Pending Tab */}
            {!loadingList && !listError && activeTab === 'pending' && (
              <>
                {pendingItems.length === 0 ? (
                  <div className="rounded-3xl border border-white/10 bg-white/[0.02] px-6 py-12 text-center text-sm text-[#A4ADC2]">
                    No pending external metadata items awaiting manual review.
                  </div>
                ) : (
                  <div className="grid gap-6 lg:grid-cols-12">
                    <div className="space-y-3 lg:col-span-5">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-[#949FB6]">
                        Pending Queue ({pendingItems.length})
                      </h2>
                      <div className="space-y-2.5">
                        {pendingItems.map((item) => {
                          const isSelected = item.external_id === selectedExternalId;
                          return (
                            <button
                              key={`${item.provider_name}-${item.external_id}`}
                              type="button"
                              onClick={() => {
                                setSelectedExternalId(item.external_id);
                                setSelectedCanonicalId(null);
                                setReviewNote('');
                                setActionError(null);
                                setActionSuccess(null);
                              }}
                              className={`w-full rounded-2xl border p-4 text-left transition ${
                                isSelected
                                  ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/10'
                                  : 'border-white/10 bg-[#0B1020]/70 hover:border-white/25'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-display text-sm font-semibold text-[#F5F6FA]">
                                  {item.title}
                                </span>
                                {item.review_status === 'rejected' && (
                                  <span className="shrink-0 rounded-full border border-red-400/35 bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-200">
                                    Previously Rejected
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-xs text-[#9AA5BD]">
                                ID: {item.external_id} · {formatDate(item.release_date)} ·{' '}
                                {item.original_language?.toUpperCase() || 'Not provided'}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-5 lg:col-span-7">
                      {selectedPending && (
                        <div className="space-y-4 rounded-3xl border border-white/10 bg-[#0B1020]/85 p-5">
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                              External Provider Metadata
                            </p>
                            <h3 className="mt-1 font-display text-xl font-semibold text-[#F5F6FA]">
                              {selectedPending.title}
                            </h3>
                          </div>

                          <dl className="grid grid-cols-2 gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs sm:grid-cols-3">
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                Provider / ID
                              </dt>
                              <dd className="mt-0.5 text-[#E6EAF4]">
                                {selectedPending.provider_name} #{selectedPending.external_id}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                Release Date
                              </dt>
                              <dd className="mt-0.5 text-[#E6EAF4]">
                                {formatDate(selectedPending.release_date)}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                Language
                              </dt>
                              <dd className="mt-0.5 text-[#E6EAF4]">
                                {getRawFormatLabel(selectedPending.raw_format, 'primaryLanguage') ??
                                  selectedPending.original_language?.toUpperCase() ??
                                  'Not provided'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                Runtime
                              </dt>
                              <dd className="mt-0.5 text-[#E6EAF4]">
                                {getRawFormatLabel(selectedPending.raw_format, 'durationMinutes') ??
                                  'Not provided'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                IN CBFC
                              </dt>
                              <dd className="mt-0.5 text-[#F0D59B]">
                                {getRawFormatLabel(selectedPending.raw_format, 'certification') ??
                                  'Unverified'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-[10px] uppercase tracking-wider text-[#8E98B2]">
                                Genres
                              </dt>
                              <dd className="mt-0.5 text-[#E6EAF4]">
                                {formatGenres(selectedPending.genres)}
                              </dd>
                            </div>
                          </dl>

                          <p className="text-xs leading-relaxed text-[#A4ADC2]">
                            {selectedPending.overview?.trim() || 'Overview: Not provided'}
                          </p>

                          {selectedPending.review_status === 'rejected' &&
                            selectedPending.review_note && (
                              <p className="rounded-xl border border-red-400/25 bg-red-500/[0.06] px-3 py-2 text-xs text-red-200">
                                Prior rejection note: {selectedPending.review_note}
                              </p>
                            )}

                          {selectedPending.attribution_text && (
                            <SourceAttribution
                              sourceMeta={{
                                isDemo: false,
                                providerName: selectedPending.provider_name,
                                fetchedAt: selectedPending.fetched_at,
                                isStale: false,
                                attributionText: selectedPending.attribution_text,
                                attributionUrl: selectedPending.attribution_url,
                              }}
                            />
                          )}
                        </div>
                      )}

                      {/* Canonical Provider Movies Picker */}
                      <div className="space-y-4 rounded-3xl border border-white/10 bg-[#0B1020]/85 p-5">
                        <div>
                          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#D4AF5F]">
                            Canonical Provider Movies (Demo Excluded)
                          </p>
                          <p className="mt-1 text-xs text-[#9AA5BD]">
                            {canDecide
                              ? "Select an existing data_source = 'provider' movie to approve a manual match. No auto-matching is performed."
                              : 'Browse existing provider-sourced canonical movies (read-only).'}
                          </p>
                        </div>

                        <form onSubmit={handleCanonicalSearch} className="flex gap-2">
                          <div className="relative flex-1">
                            <Search
                              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E98B2]"
                              aria-hidden="true"
                            />
                            <input
                              type="search"
                              value={canonicalQuery}
                              onChange={(e) => setCanonicalQuery(e.target.value)}
                              maxLength={100}
                              placeholder="Search provider canonical movies..."
                              aria-label="Search provider canonical movies"
                              className="w-full rounded-xl border border-white/15 bg-[#060913] py-2 pl-9 pr-3 text-xs text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={loadingCanonical}
                            className="rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2 text-xs font-medium text-[#E6EAF4] transition hover:border-[#D4AF5F]/40 disabled:opacity-50"
                          >
                            Search
                          </button>
                        </form>

                        {canonicalError && (
                          <p role="alert" className="text-xs text-red-300">
                            {canonicalError}
                          </p>
                        )}

                        {loadingCanonical ? (
                          <p className="text-xs text-[#949FB6]">Loading provider movies...</p>
                        ) : canonicalMovies.length === 0 ? (
                          <p className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-4 text-center text-xs text-[#949FB6]">
                            No matching provider-sourced canonical movies found.
                          </p>
                        ) : (
                          <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                            {canonicalMovies.map((movie) => {
                              const picked = movie.id === selectedCanonicalId;
                              return (
                                <button
                                  key={movie.id}
                                  type="button"
                                  disabled={!canDecide}
                                  onClick={() => canDecide && setSelectedCanonicalId(movie.id)}
                                  className={`w-full rounded-xl border px-3 py-2.5 text-left text-xs transition ${
                                    picked
                                      ? 'border-emerald-400/60 bg-emerald-500/10 text-emerald-100'
                                      : 'border-white/10 bg-white/[0.02] text-[#D2D8E6] hover:border-white/25'
                                  } disabled:cursor-default`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold">{movie.title}</span>
                                    <span className="text-[10px] text-[#9AA5BD]">
                                      {formatDate(movie.release_date)}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[10px] text-[#8E98B2]">
                                    {movie.slug} · {movie.primary_language || 'Not provided'} ·{' '}
                                    {movie.certification || 'Unverified'} ·{' '}
                                    {movie.duration_minutes
                                      ? `${movie.duration_minutes} min`
                                      : 'Not provided'}
                                  </p>
                                  <p className="mt-0.5 font-mono text-[10px] text-[#7E88A3]">
                                    UUID: {movie.id}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {canDecide && (
                          <div className="space-y-3 border-t border-white/[0.08] pt-4">
                            <div>
                              <div className="flex items-center justify-between">
                                <label
                                  htmlFor="review-note"
                                  className="text-xs font-medium text-[#CBD3E6]"
                                >
                                  Review Note (optional)
                                </label>
                                <span className="text-[10px] text-[#8E98B2]">
                                  {reviewNote.length} / 500
                                </span>
                              </div>
                              <textarea
                                id="review-note"
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                maxLength={500}
                                rows={3}
                                placeholder="Document why this match was approved or rejected..."
                                className="mt-1.5 w-full rounded-xl border border-white/15 bg-[#060913] px-3 py-2 text-xs text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                              />
                            </div>

                            <div className="flex flex-wrap gap-3">
                              <button
                                type="button"
                                onClick={() => void handleDecision('approve')}
                                disabled={submitting || !selectedPending || !selectedCanonicalId}
                                className="bg-gold-gradient inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12] transition disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {submitting ? 'Saving...' : 'Approve Match'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDecision('reject')}
                                disabled={submitting || !selectedPending}
                                className="inline-flex items-center gap-2 rounded-full border border-red-400/40 bg-red-500/10 px-5 py-2.5 text-xs font-semibold text-red-200 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                {submitting ? 'Saving...' : 'Reject Metadata'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* History Tabs: Approved / Rejected / All History */}
            {!loadingList &&
              !listError &&
              (activeTab === 'approved' || activeTab === 'rejected' || activeTab === 'all') && (
                <>
                  {historyItems.length === 0 ? (
                    <div className="rounded-3xl border border-white/10 bg-white/[0.02] px-6 py-12 text-center text-sm text-[#A4ADC2]">
                      No {activeTab === 'all' ? '' : `${activeTab} `}review records found.
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-3xl border border-white/10 bg-[#0B1020]/80">
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[680px] text-left text-xs">
                          <thead className="border-b border-white/10 bg-white/[0.03] text-[10px] uppercase tracking-wider text-[#949FB6]">
                            <tr>
                              <th className="px-4 py-3">External Metadata</th>
                              <th className="px-4 py-3">Status</th>
                              <th className="px-4 py-3">Canonical Provider Movie</th>
                              <th className="px-4 py-3">Review Note</th>
                              <th className="px-4 py-3">Reviewed</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.06]">
                            {historyItems.map((row) => (
                              <tr
                                key={`${row.provider_name}-${row.external_id}-${row.reviewed_at}`}
                                className="text-[#D2D8E6]"
                              >
                                <td className="px-4 py-3">
                                  <p className="font-semibold text-[#F5F6FA]">
                                    {row.metadata_title}
                                  </p>
                                  <p className="text-[10px] text-[#8E98B2]">
                                    {row.provider_name} #{row.external_id} ·{' '}
                                    {formatDate(row.metadata_release_date)}
                                  </p>
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                                      row.review_status === 'approved'
                                        ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                                        : 'border-red-400/35 bg-red-500/10 text-red-200'
                                    }`}
                                  >
                                    {row.review_status}
                                  </span>
                                </td>
                                <td className="px-4 py-3">
                                  {row.canonical_movie_id ? (
                                    <div>
                                      <p className="font-medium text-[#E6EAF4]">
                                        {row.canonical_title || 'Not provided'}
                                      </p>
                                      <p className="font-mono text-[10px] text-[#8E98B2]">
                                        {row.canonical_movie_id}
                                      </p>
                                    </div>
                                  ) : (
                                    <span className="text-[#7E88A3]">—</span>
                                  )}
                                </td>
                                <td className="max-w-xs px-4 py-3 text-[#A4ADC2]">
                                  {row.review_note?.trim() || '—'}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 text-[#9AA5BD]">
                                  {formatDateTime(row.reviewed_at)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}

            {/* Admin-Only Audit Logs Tab & Session Revocation */}
            {!loadingList && !listError && activeTab === 'audit' && isAdmin && (
              <div className="space-y-6">
                <form
                  onSubmit={handleAuditFilterSubmit}
                  className="flex flex-wrap items-end gap-3 rounded-2xl border border-white/10 bg-[#0B1020]/75 p-4 text-xs"
                >
                  <div>
                    <label htmlFor="audit-action" className="block text-[10px] uppercase tracking-wider text-[#949FB6]">
                      Action
                    </label>
                    <select
                      id="audit-action"
                      value={auditActionFilter}
                      onChange={(e) => setAuditActionFilter(e.target.value)}
                      className="mt-1 rounded-xl border border-white/15 bg-[#060913] px-3 py-2 text-xs text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
                    >
                      {AUDIT_ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-[220px] flex-1">
                    <label htmlFor="audit-email" className="block text-[10px] uppercase tracking-wider text-[#949FB6]">
                      Actor Email
                    </label>
                    <input
                      id="audit-email"
                      type="email"
                      value={auditEmailFilter}
                      onChange={(e) => setAuditEmailFilter(e.target.value)}
                      maxLength={254}
                      placeholder="Filter by exact email..."
                      className="mt-1 w-full rounded-xl border border-white/15 bg-[#060913] px-3 py-2 text-xs text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-xl border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-4 py-2 font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20"
                  >
                    Filter Logs
                  </button>
                </form>

                {auditItems.length === 0 ? (
                  <div className="rounded-3xl border border-white/10 bg-white/[0.02] px-6 py-10 text-center text-sm text-[#A4ADC2]">
                    No audit log entries match the current filter.
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-3xl border border-white/10 bg-[#0B1020]/80">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[720px] text-left text-xs">
                        <thead className="border-b border-white/10 bg-white/[0.03] text-[10px] uppercase tracking-wider text-[#949FB6]">
                          <tr>
                            <th className="px-4 py-3">Timestamp</th>
                            <th className="px-4 py-3">Actor</th>
                            <th className="px-4 py-3">Action</th>
                            <th className="px-4 py-3">Target</th>
                            <th className="px-4 py-3">Change</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                          {auditItems.map((entry) => (
                            <tr key={entry.id} className="text-[#D2D8E6]">
                              <td className="whitespace-nowrap px-4 py-3 text-[#9AA5BD]">
                                {formatDateTime(entry.created_at)}
                              </td>
                              <td className="px-4 py-3">
                                <p className="font-medium text-[#F5F6FA]">{entry.actor_email}</p>
                                <p className="text-[10px] uppercase text-[#8E98B2]">
                                  {entry.actor_role}
                                </p>
                              </td>
                              <td className="px-4 py-3 font-mono text-[11px] text-[#F0D59B]">
                                {entry.action}
                              </td>
                              <td className="px-4 py-3 text-[#B8C0D4]">
                                {entry.target_type ? `${entry.target_type}: ` : ''}
                                {entry.target_id || '—'}
                              </td>
                              <td className="max-w-xs px-4 py-3 text-[11px] text-[#9AA5BD]">
                                {entry.new_state
                                  ? `${entry.previous_state ? `${String(entry.previous_state.reviewStatus ?? 'prev')} → ` : ''}${String(entry.new_state.reviewStatus ?? entry.new_state.role ?? 'updated')}`
                                  : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Admin Session Revocation */}
                <div className="rounded-3xl border border-white/10 bg-[#0B1020]/80 p-5">
                  <h3 className="font-display text-base font-semibold text-[#F5F6FA]">
                    Revoke User Sessions (Admin)
                  </h3>
                  <p className="mt-1 text-xs text-[#9AA5BD]">
                    Invalidate all active sessions for a specific reviewer UUID via{' '}
                    <code>POST /api/auth/admin/revoke-sessions</code>.
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRevokeSessions(revokeUserIdInput.trim());
                    }}
                    className="mt-4 flex flex-wrap gap-3"
                  >
                    <input
                      type="text"
                      value={revokeUserIdInput}
                      onChange={(e) => setRevokeUserIdInput(e.target.value)}
                      required
                      placeholder="Target user UUID"
                      aria-label="Target user UUID to revoke sessions"
                      className="min-w-[280px] flex-1 rounded-xl border border-white/15 bg-[#060913] px-3 py-2 font-mono text-xs text-[#F5F6FA] placeholder-[#6B7691] focus:border-[#D4AF5F]/60 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={revokingSessions || !revokeUserIdInput.trim()}
                      className="rounded-full border border-red-400/40 bg-red-500/10 px-5 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-500/20 disabled:opacity-40"
                    >
                      {revokingSessions ? 'Revoking...' : 'Revoke User Sessions'}
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </PageTransition>
  );
}
