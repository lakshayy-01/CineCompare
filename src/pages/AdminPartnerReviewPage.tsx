import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  CheckCircle2,
  Link2,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { SectionHeader } from '../components/ui/SectionHeader';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { isAbortError } from '../services/cinemaAdapter';
import { AdminAuthApiError, loginAdmin, logoutAdmin } from '../services/adminAuthClient';
import {
  assignPartnerCinemaApi,
  createPartnerAccountApi,
  decidePartnerSubmission,
  fetchAdminProviderCinemas,
  fetchPartnerAccounts,
  fetchPartnerSubmissionsForReview,
  PartnerApiError,
  setPartnerAccountActive,
  unassignPartnerCinemaApi,
} from '../services/partnerDashboardClient';
import type { AdminSessionState } from '../types/metadataReview';
import type {
  AdminPartnerAccount,
  AdminProviderCinemaOption,
  PartnerSubmission,
  PartnerSubmissionStatus,
} from '../types/partnerDashboard';
import { formatFetchedAt } from '../utils/source';

type AdminTab = 'submissions' | 'accounts';

function prettyValue(val: unknown): string {
  if (val === null || val === undefined) return 'Not provided';
  if (Array.isArray(val)) return val.length > 0 ? val.join(', ') : 'None';
  if (typeof val === 'object') return JSON.stringify(val, null, 2);
  return String(val);
}

/**
 * Feature-flagged Admin/Reviewer Partner Oversight Console (`VITE_ENABLE_PARTNER_DASHBOARD=true`).
 * - Compares proposed partner changes side-by-side against current approved data.
 * - Rejections require an explicit reason. Only approved submissions publish into
 *   `cinemas` / `showtimes` as `source_type='partner'`.
 * - Admin-only tab provisions/activates partner accounts and assigns provider cinemas.
 * - Holds session tokens strictly in React memory.
 */
export function AdminPartnerReviewPage() {
  const [session, setSession] = useState<AdminSessionState | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('submissions');
  const [statusFilter, setStatusFilter] = useState<'all' | PartnerSubmissionStatus>('pending');
  const [submissions, setSubmissions] = useState<PartnerSubmission[]>([]);
  const [accounts, setAccounts] = useState<AdminPartnerAccount[]>([]);
  const [providerCinemas, setProviderCinemas] = useState<AdminProviderCinemaOption[]>([]);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newCinemaIds, setNewCinemaIds] = useState<string[]>([]);
  const [assignSelectMap, setAssignSelectMap] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const isAdmin = session?.user.role === 'admin';
  const canDecide = session?.user.role === 'reviewer' || session?.user.role === 'admin';
  const canReadReview =
    session?.user.role === 'viewer' ||
    session?.user.role === 'reviewer' ||
    session?.user.role === 'admin';

  const handleAuthError = useCallback((err: unknown): boolean => {
    if (err instanceof PartnerApiError && err.isUnauthorized) {
      setSession(null);
      setLoginError(
        err.isSessionExpired
          ? 'Session timed out. Please sign in again.'
          : 'Session invalid. Please sign in again.'
      );
      return true;
    }
    return false;
  }, []);

  const loadData = useCallback(
    async (activeSession: AdminSessionState, signal?: AbortSignal) => {
      if (activeSession.user.role === 'cinema_partner') return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const subRes = await fetchPartnerSubmissionsForReview({
          token: activeSession.token,
          status: statusFilter,
          signal,
        });
        if (signal?.aborted) return;
        setSubmissions(subRes.items);

        if (activeSession.user.role === 'admin') {
          const [accRes, cinRes] = await Promise.all([
            fetchPartnerAccounts({ token: activeSession.token, signal }),
            fetchAdminProviderCinemas({ token: activeSession.token, signal }),
          ]);
          if (signal?.aborted) return;
          setAccounts(accRes.items);
          setProviderCinemas(cinRes.items);
        }
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        if (!handleAuthError(err)) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load review queue.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [statusFilter, handleAuthError]
  );

  useEffect(() => {
    if (!session || !canReadReview) return;
    const controller = new AbortController();
    loadData(session, controller.signal);
    return () => controller.abort();
  }, [session, canReadReview, loadData]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError(null);
    try {
      const res = await loginAdmin({
        credentials: { email: emailInput, password: passwordInput },
      });
      setSession({
        token: res.token,
        user: res.user,
        expiresAt: res.expiresAt,
        idleTimeoutSeconds: res.idleTimeoutSeconds,
      });
      setPasswordInput('');
    } catch (err) {
      setLoginError(err instanceof AdminAuthApiError ? err.message : 'Unable to sign in.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (!session) return;
    try {
      await logoutAdmin({ token: session.token });
    } catch {
      // Clear local session regardless
    } finally {
      setSession(null);
      setSubmissions([]);
      setAccounts([]);
      setProviderCinemas([]);
    }
  };

  const handleDecision = async (submissionId: string, decision: 'approve' | 'reject') => {
    if (!session) return;
    const note = (reviewNotes[submissionId] ?? '').trim();
    if (decision === 'reject' && !note) {
      setErrorMsg('Enter a clear reason before rejecting a partner submission.');
      return;
    }
    setWorking(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await decidePartnerSubmission({
        token: session.token,
        submissionId,
        decision,
        reviewNote: note || null,
      });
      setSuccessMsg(
        decision === 'approve'
          ? 'Submission approved and published as source_type=partner.'
          : 'Submission rejected with reviewer reason recorded.'
      );
      setReviewNotes((prev) => ({ ...prev, [submissionId]: '' }));
      await loadData(session);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Review decision failed.');
      }
    } finally {
      setWorking(false);
    }
  };

  const handleCreatePartner = async (e: FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setWorking(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await createPartnerAccountApi({
        token: session.token,
        email: newEmail.trim().toLowerCase(),
        displayName: newName.trim(),
        password: newPassword,
        cinemaIds: newCinemaIds,
      });
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewCinemaIds([]);
      setSuccessMsg('Cinema partner account created and assigned.');
      await loadData(session);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create partner account.');
      }
    } finally {
      setWorking(false);
    }
  };

  const handleToggleAccount = async (acc: AdminPartnerAccount) => {
    if (!session) return;
    setWorking(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await setPartnerAccountActive({
        token: session.token,
        userId: acc.id,
        isActive: !acc.isActive,
      });
      setSuccessMsg(
        acc.isActive
          ? `Deactivated ${acc.email} and revoked active sessions.`
          : `Activated ${acc.email}.`
      );
      await loadData(session);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to update account status.');
      }
    } finally {
      setWorking(false);
    }
  };

  const handleAssign = async (userId: string) => {
    if (!session) return;
    const cinemaId = assignSelectMap[userId];
    if (!cinemaId) return;
    setWorking(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await assignPartnerCinemaApi({ token: session.token, userId, cinemaId });
      setSuccessMsg('Cinema assigned to partner.');
      await loadData(session);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to assign cinema.');
      }
    } finally {
      setWorking(false);
    }
  };

  const handleUnassign = async (userId: string, cinemaId: string) => {
    if (!session) return;
    setWorking(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await unassignPartnerCinemaApi({ token: session.token, userId, cinemaId });
      setSuccessMsg('Cinema assignment removed.');
      await loadData(session);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to remove assignment.');
      }
    } finally {
      setWorking(false);
    }
  };

  return (
    <PageTransition>
      <div className="mx-auto max-w-6xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        <SectionHeader
          eyebrow="Internal Oversight · Admin & Reviewer"
          title="Partner Submissions Review"
          description="Verify cinema partner updates side-by-side against currently approved records before publishing. Manage partner accounts and cinema assignments (admin only)."
        />

        {!session ? (
          <div className="mx-auto mt-10 max-w-md rounded-3xl border border-white/10 bg-[#0B1020]/90 p-7 shadow-2xl">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-[#D4AF5F]" />
              <h2 className="font-display text-2xl font-semibold text-[#F5F6FA]">
                Reviewer / Admin Sign In
              </h2>
            </div>
            {loginError && (
              <div className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {loginError}
              </div>
            )}
            <form onSubmit={handleLogin} className="mt-5 space-y-4">
              <label className="block text-xs text-[#C6CDE0]">
                Email
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                />
              </label>
              <label className="block text-xs text-[#C6CDE0]">
                Password
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                />
              </label>
              <button
                type="submit"
                disabled={loggingIn}
                className="bg-gold-gradient w-full rounded-full py-3 text-sm font-semibold text-[#080A12] disabled:opacity-60"
              >
                {loggingIn ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          </div>
        ) : !canReadReview ? (
          <div className="mt-10 rounded-3xl border border-rose-400/30 bg-rose-500/10 p-8 text-center">
            <ShieldAlert className="mx-auto h-8 w-8 text-rose-300" />
            <h2 className="mt-3 font-display text-2xl font-semibold text-[#F5F6FA]">
              Access restricted
            </h2>
            <p className="mt-2 text-sm text-rose-100">
              Cinema partner accounts cannot access the admin review dashboard or approve their own
              submissions.
            </p>
            <button
              type="button"
              onClick={handleLogout}
              className="mt-5 rounded-full border border-white/15 px-5 py-2 text-xs text-[#F5F6FA]"
            >
              Sign Out
            </button>
          </div>
        ) : (
          <div className="mt-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#0B1020]/90 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#F0D59B]">
                  {session.user.role}
                </span>
                <span className="text-sm font-semibold text-[#F5F6FA]">
                  {session.user.displayName}
                </span>
                <span className="text-xs text-[#8E98B2]">{session.user.email}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadData(session)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2 text-xs text-[#D2D8E6]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2 text-xs text-[#D2D8E6]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-2xl border border-rose-400/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="rounded-2xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
                {successMsg}
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-b border-white/[0.08] pb-3">
              <button
                type="button"
                onClick={() => setActiveTab('submissions')}
                className={`rounded-full border px-4 py-2 text-xs font-semibold ${
                  activeTab === 'submissions'
                    ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                    : 'border-white/10 text-[#9AA4BC]'
                }`}
              >
                Submissions Queue
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setActiveTab('accounts')}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold ${
                    activeTab === 'accounts'
                      ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                      : 'border-white/10 text-[#9AA4BC]'
                  }`}
                >
                  Partner Accounts &amp; Assignments
                </button>
              )}
            </div>

            {loading ? (
              <SkeletonComparisonRow />
            ) : activeTab === 'submissions' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {(['pending', 'approved', 'rejected', 'all'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatusFilter(s)}
                      className={`rounded-full border px-3 py-1.5 text-xs capitalize ${
                        statusFilter === s
                          ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                          : 'border-white/10 text-[#9AA4BC]'
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>

                {submissions.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-white/12 px-5 py-12 text-center text-sm text-[#8E98B2]">
                    No {statusFilter === 'all' ? '' : `${statusFilter} `}partner submissions found.
                  </p>
                ) : (
                  submissions.map((sub) => {
                    const currentData = sub.currentApproved ?? sub.previousSnapshot ?? {};
                    const proposedData = sub.proposedPayload ?? {};
                    const keys = [...new Set([...Object.keys(currentData), ...Object.keys(proposedData)])];

                    return (
                      <article
                        key={sub.id}
                        className="space-y-4 rounded-3xl border border-white/[0.08] bg-[#0B1020]/90 p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                              {sub.cinemaName ?? 'Cinema'} ·{' '}
                              {sub.submissionType === 'cinema_profile'
                                ? 'Profile Update'
                                : 'Showtime Update'}
                            </h3>
                            <p className="text-xs text-[#8E98B2]">
                              {sub.area}, {sub.cityName} · Submitted by{' '}
                              {sub.submittedByEmail ?? 'partner'} ·{' '}
                              {formatFetchedAt(sub.createdAt) ?? '—'}
                            </p>
                          </div>
                          <span className="rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#F0D59B]">
                            {sub.status}
                          </span>
                        </div>

                        {/* Side-by-side comparison table */}
                        <div className="overflow-x-auto rounded-2xl border border-white/[0.06]">
                          <table className="w-full min-w-[600px] text-left text-xs">
                            <thead className="bg-white/[0.03] text-[10.5px] uppercase tracking-wider text-[#9AA4BC]">
                              <tr>
                                <th className="px-4 py-2.5">Field</th>
                                <th className="px-4 py-2.5">Current Approved</th>
                                <th className="px-4 py-2.5 text-[#F0D59B]">Proposed Partner Value</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[0.05]">
                              {keys.map((key) => {
                                const before = prettyValue(currentData[key]);
                                const after = prettyValue(proposedData[key]);
                                const changed = before !== after;
                                return (
                                  <tr key={key} className={changed ? 'bg-[#D4AF5F]/[0.05]' : ''}>
                                    <td className="px-4 py-2 font-mono text-[11px] text-[#9AA4BC]">
                                      {key}
                                    </td>
                                    <td className="whitespace-pre-wrap px-4 py-2 text-[#A4ADC2]">
                                      {before}
                                    </td>
                                    <td className="whitespace-pre-wrap px-4 py-2 font-medium text-[#F5F6FA]">
                                      {after}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {sub.partnerNote && (
                          <p className="text-xs text-[#C6CDE0]">
                            <strong className="text-[#9AA4BC]">Partner note:</strong>{' '}
                            {sub.partnerNote}
                          </p>
                        )}
                        {sub.reviewNote && (
                          <p className="text-xs text-[#E2E7F2]">
                            <strong className="text-[#F0D59B]">Decision note:</strong>{' '}
                            {sub.reviewNote}
                          </p>
                        )}

                        {sub.status === 'pending' && canDecide && (
                          <div className="flex flex-col gap-3 border-t border-white/[0.07] pt-4 sm:flex-row sm:items-end">
                            <label className="flex-1 text-xs text-[#C6CDE0]">
                              Reviewer note (required when rejecting)
                              <input
                                value={reviewNotes[sub.id] ?? ''}
                                onChange={(e) =>
                                  setReviewNotes((prev) => ({ ...prev, [sub.id]: e.target.value }))
                                }
                                placeholder="Reason for rejection or optional approval note"
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2 text-xs text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={working}
                                onClick={() => handleDecision(sub.id, 'reject')}
                                className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/45 bg-rose-500/12 px-4 py-2 text-xs font-semibold text-rose-200 disabled:opacity-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Reject
                              </button>
                              <button
                                type="button"
                                disabled={working}
                                onClick={() => handleDecision(sub.id, 'approve')}
                                className="bg-gold-gradient inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-xs font-semibold text-[#080A12] disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Approve &amp; Publish
                              </button>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            ) : (
              /* Admin-only partner accounts & cinema assignments */
              <div className="space-y-8">
                <form
                  onSubmit={handleCreatePartner}
                  className="space-y-4 rounded-3xl border border-white/[0.08] bg-[#0B1020]/90 p-6"
                >
                  <div className="flex items-center gap-2">
                    <UserPlus className="h-4 w-4 text-[#D4AF5F]" />
                    <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                      Provision Cinema Partner Account
                    </h3>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <label className="text-xs text-[#C6CDE0]">
                      Partner Email *
                      <input
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2 text-sm text-[#F5F6FA]"
                      />
                    </label>
                    <label className="text-xs text-[#C6CDE0]">
                      Display Name *
                      <input
                        required
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2 text-sm text-[#F5F6FA]"
                      />
                    </label>
                    <label className="text-xs text-[#C6CDE0]">
                      Initial Password *
                      <input
                        type="password"
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2 text-sm text-[#F5F6FA]"
                      />
                    </label>
                  </div>

                  {providerCinemas.length > 0 && (
                    <div>
                      <span className="text-xs text-[#C6CDE0]">
                        Assign Provider Cinemas (non-demo only)
                      </span>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {providerCinemas.map((c) => {
                          const checked = newCinemaIds.includes(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              aria-pressed={checked}
                              onClick={() =>
                                setNewCinemaIds((prev) =>
                                  prev.includes(c.id)
                                    ? prev.filter((id) => id !== c.id)
                                    : [...prev, c.id]
                                )
                              }
                              className={`rounded-lg border px-3 py-1.5 text-xs ${
                                checked
                                  ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                                  : 'border-white/10 text-[#9AA4BC]'
                              }`}
                            >
                              {c.name} ({c.area})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={working}
                    className="bg-gold-gradient rounded-full px-6 py-2.5 text-xs font-semibold text-[#080A12] disabled:opacity-60"
                  >
                    Create Partner Account
                  </button>
                </form>

                <div className="space-y-3">
                  {accounts.length === 0 ? (
                    <p className="rounded-2xl border border-dashed border-white/12 px-5 py-10 text-center text-sm text-[#8E98B2]">
                      No cinema partner accounts provisioned yet.
                    </p>
                  ) : (
                    accounts.map((acc) => (
                      <article
                        key={acc.id}
                        className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0B1020]/85 p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-[#F5F6FA]">{acc.displayName}</p>
                            <p className="text-xs text-[#8E98B2]">{acc.email}</p>
                          </div>
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => handleToggleAccount(acc)}
                            className={`rounded-full border px-3.5 py-1.5 text-xs font-medium ${
                              acc.isActive
                                ? 'border-emerald-400/40 bg-emerald-500/12 text-emerald-200'
                                : 'border-rose-400/40 bg-rose-500/12 text-rose-200'
                            }`}
                          >
                            {acc.isActive ? 'Active (Click to deactivate)' : 'Inactive (Click to activate)'}
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {acc.assignments
                            .filter((a) => a.isActive)
                            .map((a) => (
                              <span
                                key={a.cinemaId}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/10 px-3 py-1 text-xs text-[#F0D59B]"
                              >
                                <Building2 className="h-3 w-3" />
                                {a.cinemaName} ({a.area})
                                <button
                                  type="button"
                                  disabled={working}
                                  onClick={() => handleUnassign(acc.id, a.cinemaId)}
                                  className="ml-1 text-[#C6CDE0] hover:text-rose-300"
                                  aria-label={`Remove ${a.cinemaName}`}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                        </div>

                        {providerCinemas.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2 pt-2">
                            <select
                              value={assignSelectMap[acc.id] ?? ''}
                              onChange={(e) =>
                                setAssignSelectMap((prev) => ({
                                  ...prev,
                                  [acc.id]: e.target.value,
                                }))
                              }
                              className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-1.5 text-xs text-[#F5F6FA]"
                            >
                              <option value="">Select provider cinema to assign...</option>
                              {providerCinemas.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} — {c.area}, {c.cityName}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={working || !assignSelectMap[acc.id]}
                              onClick={() => handleAssign(acc.id)}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/45 px-3.5 py-1.5 text-xs font-medium text-[#F0D59B] disabled:opacity-40"
                            >
                              <Link2 className="h-3.5 w-3.5" />
                              Assign
                            </button>
                          </div>
                        )}
                      </article>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
