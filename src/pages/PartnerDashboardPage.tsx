import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Info,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { SectionHeader } from '../components/ui/SectionHeader';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { AvailabilityBadge } from '../components/compare/AvailabilityBadge';
import { isAbortError } from '../services/cinemaAdapter';
import { AdminAuthApiError, loginAdmin, logoutAdmin } from '../services/adminAuthClient';
import {
  fetchAssignedCinemas,
  fetchCinemaWorkspace,
  PartnerApiError,
  submitPartnerChange,
  updatePartnerSubmission,
} from '../services/partnerDashboardClient';
import type { AdminSessionState } from '../types/metadataReview';
import type {
  AvailabilityStatus,
  PricingCompleteness,
  ScreenFormat,
} from '../types/cinecompare';
import type {
  PartnerAssignedCinema,
  PartnerCinemaProfilePayload,
  PartnerShowtimePayload,
  PartnerSubmission,
  PartnerWorkspaceResponse,
} from '../types/partnerDashboard';
import { getTodayIstDateKey } from '../utils/dates';
import { formatInr } from '../utils/format';
import { formatFetchedAt, sanitizeHttpsUrl } from '../utils/source';

type PartnerTab = 'profile' | 'showtimes' | 'history';

const FORMAT_OPTIONS: ScreenFormat[] = [
  '2D',
  '3D',
  'IMAX',
  '3D IMAX',
  'Dolby Atmos',
  '4DX',
  'Laser',
  'Gold Class',
  'ScreenX',
  'Onyx',
  'ICE',
];

const SEAT_TIER_OPTIONS: Array<PartnerShowtimePayload['seatTier']> = [
  'Classic',
  'Prime',
  'Executive',
  'Recliner',
];

const AVAILABILITY_OPTIONS: Array<{ value: AvailabilityStatus; label: string }> = [
  { value: 'unknown', label: 'Unknown / Not provided' },
  { value: 'available', label: 'Available' },
  { value: 'filling_fast', label: 'Filling fast' },
  { value: 'limited', label: 'Limited' },
  { value: 'sold_out', label: 'Sold out' },
];

function statusBadgeClass(status: PartnerSubmission['status']): string {
  if (status === 'approved') return 'border-emerald-400/40 bg-emerald-500/12 text-emerald-200';
  if (status === 'rejected') return 'border-rose-400/40 bg-rose-500/12 text-rose-200';
  return 'border-amber-400/40 bg-amber-500/12 text-amber-200';
}

function rupeesInputToPaise(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return Number.NaN;
  return Math.round(num * 100);
}

function paiseToRupeesInput(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '';
  return String(Math.round(paise) / 100);
}

function formatPaiseDisplay(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return 'Not provided';
  return formatInr(paise / 100);
}

/**
 * Feature-flagged Cinema Partner Dashboard (`VITE_ENABLE_PARTNER_DASHBOARD=true`).
 * - Reuses existing DB-backed auth (`/api/auth/admin/login`). Session tokens live
 *   strictly in React memory (never persisted to browser storage or URLs).
 * - All edits submit to `partner_submissions` for admin/reviewer verification —
 *   partners can never approve/publish their own changes or access unassigned cinemas.
 * - Never applies demo GST or fabricates missing prices or seat availability.
 */
export function PartnerDashboardPage() {
  const [session, setSession] = useState<AdminSessionState | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [cinemas, setCinemas] = useState<PartnerAssignedCinema[]>([]);
  const [selectedCinemaId, setSelectedCinemaId] = useState<string>('');
  const [workspace, setWorkspace] = useState<PartnerWorkspaceResponse | null>(null);
  const [activeTab, setActiveTab] = useState<PartnerTab>('profile');

  const [loadingList, setLoadingList] = useState(false);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Editing an existing pending submission
  const [editingSubmissionId, setEditingSubmissionId] = useState<string | null>(null);

  // Profile form state
  const [profName, setProfName] = useState('');
  const [profBrand, setProfBrand] = useState('');
  const [profArea, setProfArea] = useState('');
  const [profAddress, setProfAddress] = useState('');
  const [profFormats, setProfFormats] = useState<ScreenFormat[]>([]);
  const [profAmenities, setProfAmenities] = useState('');
  const [profScreenCount, setProfScreenCount] = useState('');
  const [profFeeNote, setProfFeeNote] = useState('');
  const [profBookingUrl, setProfBookingUrl] = useState('');
  const [profNote, setProfNote] = useState('');

  // Showtime form state
  const [stTargetSlotKey, setStTargetSlotKey] = useState<string | null>(null);
  const [stMovieId, setStMovieId] = useState('');
  const [stDate, setStDate] = useState(() => getTodayIstDateKey());
  const [stTime, setStTime] = useState('07:30 PM');
  const [stLanguage, setStLanguage] = useState('Hindi');
  const [stFormat, setStFormat] = useState<string>('2D');
  const [stScreenLabel, setStScreenLabel] = useState('');
  const [stSeatTier, setStSeatTier] = useState<PartnerShowtimePayload['seatTier']>('Classic');
  const [stAvailability, setStAvailability] = useState<AvailabilityStatus>('unknown');
  const [stSeatsNote, setStSeatsNote] = useState('');
  const [stBookingUrl, setStBookingUrl] = useState('');
  const [stScheduleStatus, setStScheduleStatus] = useState<'scheduled' | 'cancelled'>('scheduled');
  const [stCompleteness, setStCompleteness] = useState<PricingCompleteness>('base_only');
  const [stBasePrice, setStBasePrice] = useState('');
  const [stFee, setStFee] = useState('');
  const [stTax, setStTax] = useState('');
  const [stFeeSourceNote, setStFeeSourceNote] = useState('');
  const [stNote, setStNote] = useState('');

  const handleAuthError = useCallback((err: unknown): boolean => {
    if (err instanceof PartnerApiError && err.isUnauthorized) {
      setSession(null);
      setCinemas([]);
      setWorkspace(null);
      setLoginError(
        err.isSessionExpired
          ? 'Your session expired due to inactivity. Please sign in again.'
          : 'Your session is no longer valid. Please sign in again.'
      );
      return true;
    }
    return false;
  }, []);

  const populateProfileForm = useCallback((cinema: PartnerAssignedCinema) => {
    setProfName(cinema.name);
    setProfBrand(cinema.brand ?? '');
    setProfArea(cinema.area);
    setProfAddress(cinema.address ?? '');
    setProfFormats(cinema.formats ?? []);
    setProfAmenities((cinema.amenities ?? []).join(', '));
    setProfScreenCount(cinema.screenCount !== null ? String(cinema.screenCount) : '');
    setProfFeeNote(cinema.baseFeeNote ?? '');
    setProfBookingUrl(cinema.officialBookingUrl ?? '');
    setProfNote('');
  }, []);

  const resetShowtimeForm = useCallback(
    (defaultMovieId = '') => {
      setEditingSubmissionId(null);
      setStTargetSlotKey(null);
      setStMovieId(defaultMovieId);
      setStDate(getTodayIstDateKey());
      setStTime('07:30 PM');
      setStLanguage('Hindi');
      setStFormat('2D');
      setStScreenLabel('');
      setStSeatTier('Classic');
      setStAvailability('unknown');
      setStSeatsNote('');
      setStBookingUrl('');
      setStScheduleStatus('scheduled');
      setStCompleteness('base_only');
      setStBasePrice('');
      setStFee('');
      setStTax('');
      setStFeeSourceNote('');
      setStNote('');
    },
    []
  );

  const loadAssignedCinemas = useCallback(
    async (activeSession: AdminSessionState, signal?: AbortSignal) => {
      if (activeSession.user.role !== 'cinema_partner') return;
      setLoadingList(true);
      setErrorMessage(null);
      try {
        const res = await fetchAssignedCinemas({ token: activeSession.token, signal });
        if (signal?.aborted) return;
        setCinemas(res.items);
        setSelectedCinemaId((prev) =>
          res.items.some((c) => c.id === prev) ? prev : (res.items[0]?.id ?? '')
        );
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        if (!handleAuthError(err)) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to load assigned cinemas.');
        }
      } finally {
        if (!signal?.aborted) setLoadingList(false);
      }
    },
    [handleAuthError]
  );

  const loadWorkspace = useCallback(
    async (activeSession: AdminSessionState, cinemaId: string, signal?: AbortSignal) => {
      if (!cinemaId || activeSession.user.role !== 'cinema_partner') return;
      setLoadingWorkspace(true);
      setErrorMessage(null);
      try {
        const ws = await fetchCinemaWorkspace({
          token: activeSession.token,
          cinemaId,
          signal,
        });
        if (signal?.aborted) return;
        setWorkspace(ws);
        populateProfileForm(ws.cinema);
        setStMovieId((prev) =>
          ws.availableMovies.some((m) => m.id === prev)
            ? prev
            : (ws.availableMovies[0]?.id ?? '')
        );
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        if (!handleAuthError(err)) {
          setErrorMessage(err instanceof Error ? err.message : 'Unable to load cinema workspace.');
        }
      } finally {
        if (!signal?.aborted) setLoadingWorkspace(false);
      }
    },
    [handleAuthError, populateProfileForm]
  );

  useEffect(() => {
    if (!session || session.user.role !== 'cinema_partner') return;
    const controller = new AbortController();
    loadAssignedCinemas(session, controller.signal);
    return () => controller.abort();
  }, [session, loadAssignedCinemas]);

  useEffect(() => {
    if (!session || session.user.role !== 'cinema_partner' || !selectedCinemaId) {
      setWorkspace(null);
      return;
    }
    const controller = new AbortController();
    loadWorkspace(session, selectedCinemaId, controller.signal);
    return () => controller.abort();
  }, [session, selectedCinemaId, loadWorkspace]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError(null);
    setSuccessMessage(null);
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
      setLoginError(
        err instanceof AdminAuthApiError
          ? err.message
          : 'Sign-in failed. Verify your credentials and try again.'
      );
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (!session) return;
    setLoggingOut(true);
    try {
      await logoutAdmin({ token: session.token });
    } catch {
      // Clear local in-memory state regardless
    } finally {
      setSession(null);
      setCinemas([]);
      setSelectedCinemaId('');
      setWorkspace(null);
      setSuccessMessage(null);
      setErrorMessage(null);
      setLoggingOut(false);
    }
  };

  const toggleFormat = (fmt: ScreenFormat) => {
    setProfFormats((prev) =>
      prev.includes(fmt) ? prev.filter((item) => item !== fmt) : [...prev, fmt]
    );
  };

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !workspace) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    const bookingUrlTrimmed = profBookingUrl.trim();
    if (bookingUrlTrimmed && !sanitizeHttpsUrl(bookingUrlTrimmed)) {
      setErrorMessage('Official booking URL must be a valid https:// URL.');
      return;
    }

    const screenCountTrimmed = profScreenCount.trim();
    let parsedScreenCount: number | null = null;
    if (screenCountTrimmed) {
      const n = Number(screenCountTrimmed);
      if (!Number.isSafeInteger(n) || n < 1 || n > 50) {
        setErrorMessage('Screen count must be a whole number between 1 and 50, or left blank.');
        return;
      }
      parsedScreenCount = n;
    }

    const payload: PartnerCinemaProfilePayload = {
      name: profName.trim(),
      brand: profBrand.trim() || null,
      area: profArea.trim(),
      address: profAddress.trim() || null,
      formats: profFormats,
      amenities: profAmenities
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
      screenCount: parsedScreenCount,
      baseFeeNote: profFeeNote.trim(),
      officialBookingUrl: bookingUrlTrimmed ? sanitizeHttpsUrl(bookingUrlTrimmed) : null,
    };

    setSubmitting(true);
    try {
      if (editingSubmissionId && activeTab === 'profile') {
        await updatePartnerSubmission({
          token: session.token,
          submissionId: editingSubmissionId,
          payload,
          partnerNote: profNote.trim() || null,
        });
        setSuccessMessage('Updated your pending cinema profile submission.');
      } else {
        await submitPartnerChange({
          token: session.token,
          cinemaId: workspace.cinema.id,
          submissionType: 'cinema_profile',
          payload,
          partnerNote: profNote.trim() || null,
        });
        setSuccessMessage(
          'Cinema profile update submitted for admin review. Changes go live only after approval.'
        );
      }
      setEditingSubmissionId(null);
      setProfNote('');
      await loadWorkspace(session, workspace.cinema.id);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to submit profile update.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleShowtimeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !workspace) return;
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!stMovieId) {
      setErrorMessage('Select a movie before submitting a showtime.');
      return;
    }

    const bookingUrlTrimmed = stBookingUrl.trim();
    if (bookingUrlTrimmed && !sanitizeHttpsUrl(bookingUrlTrimmed)) {
      setErrorMessage('Official booking URL must be a valid https:// URL.');
      return;
    }

    let pricing: PartnerShowtimePayload['pricing'];
    if (stCompleteness === 'none') {
      pricing = {
        pricingCompleteness: 'none',
        currency: 'INR',
        basePricePaise: null,
        convenienceFeePaise: null,
        taxPaise: null,
        finalPayablePaise: null,
        feeSourceNote: stFeeSourceNote.trim() || 'Pricing not provided by partner.',
      };
    } else if (stCompleteness === 'base_only') {
      const basePaise = rupeesInputToPaise(stBasePrice);
      if (basePaise === null || Number.isNaN(basePaise)) {
        setErrorMessage('Enter a valid non-negative base ticket price.');
        return;
      }
      pricing = {
        pricingCompleteness: 'base_only',
        currency: 'INR',
        basePricePaise: basePaise,
        convenienceFeePaise: null,
        taxPaise: null,
        finalPayablePaise: null,
        feeSourceNote:
          stFeeSourceNote.trim() || 'Convenience fee and taxes verified at booking partner.',
      };
    } else {
      const basePaise = rupeesInputToPaise(stBasePrice);
      const feePaise = rupeesInputToPaise(stFee);
      const taxPaise = rupeesInputToPaise(stTax);
      if (
        basePaise === null ||
        Number.isNaN(basePaise) ||
        feePaise === null ||
        Number.isNaN(feePaise) ||
        taxPaise === null ||
        Number.isNaN(taxPaise)
      ) {
        setErrorMessage(
          'Full pricing requires exact base price, convenience fee, and tax (do not guess — use "Base price only" if fees/taxes are unknown).'
        );
        return;
      }
      pricing = {
        pricingCompleteness: 'full',
        currency: 'INR',
        basePricePaise: basePaise,
        convenienceFeePaise: feePaise,
        taxPaise,
        finalPayablePaise: basePaise + feePaise + taxPaise,
        feeSourceNote: stFeeSourceNote.trim() || null,
      };
    }

    const payload: PartnerShowtimePayload = {
      movieId: stMovieId,
      showDate: stDate,
      displayTime: stTime.trim(),
      language: stLanguage.trim(),
      format: stFormat.trim(),
      screenLabel: stScreenLabel.trim() || null,
      seatTier: stSeatTier,
      availability: stAvailability,
      seatsNote: stSeatsNote.trim(),
      bookingUrl: bookingUrlTrimmed ? sanitizeHttpsUrl(bookingUrlTrimmed) : null,
      scheduleStatus: stScheduleStatus,
      pricing,
      feeSourceNote: stFeeSourceNote.trim() || null,
    };

    setSubmitting(true);
    try {
      if (editingSubmissionId) {
        await updatePartnerSubmission({
          token: session.token,
          submissionId: editingSubmissionId,
          payload,
          partnerNote: stNote.trim() || null,
        });
        setSuccessMessage('Updated your pending showtime submission.');
      } else {
        await submitPartnerChange({
          token: session.token,
          cinemaId: workspace.cinema.id,
          submissionType: 'showtime_upsert',
          targetSlotKey: stTargetSlotKey,
          payload,
          partnerNote: stNote.trim() || null,
        });
        setSuccessMessage(
          'Showtime submitted for admin verification. It will appear publicly only after approval.'
        );
      }
      resetShowtimeForm(workspace.availableMovies[0]?.id ?? '');
      await loadWorkspace(session, workspace.cinema.id);
    } catch (err) {
      if (!handleAuthError(err)) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to submit showtime.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const startEditApprovedShowtime = (slot: PartnerWorkspaceResponse['approvedShowtimes'][number]) => {
    setEditingSubmissionId(null);
    setStTargetSlotKey(slot.slotKey);
    setStMovieId(slot.movieId);
    setStDate(slot.showDate);
    setStTime(slot.displayTime);
    setStLanguage(slot.language);
    setStFormat(slot.rawFormat || slot.format);
    setStScreenLabel(slot.screenLabel ?? '');
    setStSeatTier(slot.seatTier);
    setStAvailability(slot.availability);
    setStSeatsNote(slot.seatsNote ?? '');
    setStBookingUrl(slot.bookingUrl ?? '');
    setStScheduleStatus(slot.scheduleStatus === 'cancelled' ? 'cancelled' : 'scheduled');
    setStCompleteness(slot.pricing?.pricingCompleteness ?? 'none');
    setStBasePrice(paiseToRupeesInput(slot.pricing?.basePricePaise));
    setStFee(paiseToRupeesInput(slot.pricing?.convenienceFeePaise));
    setStTax(paiseToRupeesInput(slot.pricing?.taxPaise));
    setStFeeSourceNote(slot.pricing?.feeSourceNote ?? '');
    setStNote('');
    setActiveTab('showtimes');
  };

  const startEditPendingSubmission = (sub: PartnerSubmission) => {
    const p = sub.proposedPayload;
    setEditingSubmissionId(sub.id);
    if (sub.submissionType === 'cinema_profile') {
      setProfName(String(p.name ?? ''));
      setProfBrand(String(p.brand ?? ''));
      setProfArea(String(p.area ?? ''));
      setProfAddress(String(p.address ?? ''));
      setProfFormats(Array.isArray(p.formats) ? (p.formats as ScreenFormat[]) : []);
      setProfAmenities(Array.isArray(p.amenities) ? p.amenities.join(', ') : '');
      setProfScreenCount(p.screenCount !== null && p.screenCount !== undefined ? String(p.screenCount) : '');
      setProfFeeNote(String(p.baseFeeNote ?? ''));
      setProfBookingUrl(String(p.officialBookingUrl ?? ''));
      setProfNote(sub.partnerNote ?? '');
      setActiveTab('profile');
      return;
    }

    const pricingObj = (p.pricing ?? {}) as Record<string, unknown>;
    setStTargetSlotKey(sub.targetSlotKey);
    setStMovieId(String(p.movieId ?? ''));
    setStDate(String(p.showDate ?? getTodayIstDateKey()));
    setStTime(String(p.displayTime ?? '07:30 PM'));
    setStLanguage(String(p.language ?? 'Hindi'));
    setStFormat(String(p.rawFormat ?? p.format ?? '2D'));
    setStScreenLabel(String(p.screenLabel ?? ''));
    setStSeatTier((p.seatTier as PartnerShowtimePayload['seatTier']) ?? 'Classic');
    setStAvailability((p.availability as AvailabilityStatus) ?? 'unknown');
    setStSeatsNote(String(p.seatsNote ?? ''));
    setStBookingUrl(String(p.bookingUrl ?? ''));
    setStScheduleStatus(p.scheduleStatus === 'cancelled' ? 'cancelled' : 'scheduled');
    setStCompleteness((pricingObj.pricingCompleteness as PricingCompleteness) ?? 'none');
    setStBasePrice(paiseToRupeesInput(pricingObj.basePricePaise as number | null));
    setStFee(paiseToRupeesInput(pricingObj.convenienceFeePaise as number | null));
    setStTax(paiseToRupeesInput(pricingObj.taxPaise as number | null));
    setStFeeSourceNote(String(pricingObj.feeSourceNote ?? ''));
    setStNote(sub.partnerNote ?? '');
    setActiveTab('showtimes');
  };

  return (
    <PageTransition>
      <div className="mx-auto max-w-6xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        <SectionHeader
          eyebrow="Cinema Partner Portal · Admin-Verified Workflow"
          title="Cinema Partner Dashboard"
          description="Submit profile details, movie showtimes, seat categories, formats, and official booking links for your assigned cinemas. Every change requires CineCompare admin approval before going live."
        />

        {/* Pilot / Honesty Notice */}
        <div className="mt-6 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/25 bg-[#D4AF5F]/[0.06] px-4 py-3 text-xs text-[#CFC6B0]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
          <span>
            <strong className="text-[#F0D59B]">Partner Data Rules:</strong> This portal manages
            cinema listings only — not bookings, seat locks, or payments. Leave unknown prices
            blank (saved as <em>Not provided</em>). Demo GST is never applied to partner data.
          </span>
        </div>

        {/* Unauthenticated Sign-in View (No Public Signup) */}
        {!session ? (
          <div className="mx-auto mt-10 max-w-md rounded-3xl border border-white/10 bg-[#0B1020]/90 p-7 shadow-2xl">
            <div className="flex items-center gap-2.5">
              <Building2 className="h-5 w-5 text-[#D4AF5F]" />
              <h2 className="font-display text-2xl font-semibold text-[#F5F6FA]">
                Partner Sign In
              </h2>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#9AA4BC]">
              Partner accounts are provisioned and activated by a CineCompare admin. There is no
              public signup. Session tokens stay strictly in memory for this tab.
            </p>

            {loginError && (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-400/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleLogin} className="mt-5 space-y-4">
              <label className="block text-xs font-medium text-[#C6CDE0]">
                Email
                <input
                  type="email"
                  required
                  autoComplete="username"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                />
              </label>
              <label className="block text-xs font-medium text-[#C6CDE0]">
                Password
                <input
                  type="password"
                  required
                  autoComplete="current-password"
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
        ) : session.user.role !== 'cinema_partner' ? (
          <div className="mt-10 rounded-3xl border border-amber-400/30 bg-amber-400/[0.06] p-8 text-center">
            <ShieldAlert className="mx-auto h-8 w-8 text-[#FBBF24]" />
            <h2 className="mt-3 font-display text-2xl font-semibold text-[#F5F6FA]">
              Signed in as {session.user.role}
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[#CFC6B0]">
              This workspace is strictly for <code>cinema_partner</code> accounts assigned to
              specific cinemas. Use the admin review queue to inspect or approve partner
              submissions.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                to="/admin/partner-review"
                className="bg-gold-gradient rounded-full px-6 py-2.5 text-xs font-semibold text-[#080A12]"
              >
                Open Admin Partner Review
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-full border border-white/15 px-5 py-2.5 text-xs font-medium text-[#E2E7F2] hover:border-white/30"
              >
                Sign Out
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-8 space-y-6">
            {/* Session Header Bar */}
            <div className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#0B1020]/90 p-5 sm:flex-row sm:items-center">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#F0D59B]">
                    cinema_partner
                  </span>
                  <span className="text-sm font-semibold text-[#F5F6FA]">
                    {session.user.displayName}
                  </span>
                  <span className="text-xs text-[#8E98B2]">{session.user.email}</span>
                </div>
                <p className="mt-1 text-[11px] text-[#7D87A0]">
                  Session expires {formatFetchedAt(session.expiresAt) ?? session.expiresAt} ·
                  In-memory only
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    selectedCinemaId
                      ? loadWorkspace(session, selectedCinemaId)
                      : loadAssignedCinemas(session)
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2 text-xs font-medium text-[#D2D8E6] hover:border-[#D4AF5F]/45"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={loggingOut}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2 text-xs font-medium text-[#D2D8E6] hover:border-rose-400/45 hover:text-rose-200"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {loggingOut ? 'Signing out...' : 'Sign Out'}
                </button>
              </div>
            </div>

            {errorMessage && (
              <div className="flex items-start gap-2.5 rounded-2xl border border-rose-400/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}
            {successMessage && (
              <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{successMessage}</span>
              </div>
            )}

            {loadingList ? (
              <SkeletonComparisonRow />
            ) : cinemas.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/60 px-6 py-16 text-center">
                <Building2 className="mx-auto h-10 w-10 text-[#6C768E]" />
                <h2 className="mt-4 font-display text-2xl font-semibold text-[#F5F6FA]">
                  No cinemas assigned yet
                </h2>
                <p className="mx-auto mt-2 max-w-md text-sm text-[#9AA4BC]">
                  Ask your CineCompare administrator to assign your cinema venue(s) to this
                  account. You can only view and manage explicitly assigned venues.
                </p>
              </div>
            ) : (
              <>
                {/* Cinema Selector */}
                <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#0B1020]/75 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <label className="flex flex-1 flex-col gap-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9AA4BC]">
                    Assigned Cinema
                    <select
                      value={selectedCinemaId}
                      onChange={(e) => {
                        setSelectedCinemaId(e.target.value);
                        setEditingSubmissionId(null);
                        setSuccessMessage(null);
                      }}
                      className="max-w-lg rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm font-medium normal-case tracking-normal text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                    >
                      {cinemas.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} — {c.area}, {c.cityName}
                        </option>
                      ))}
                    </select>
                  </label>
                  {workspace?.cinema.updatedAt && (
                    <p className="text-[11px] text-[#8E98B2]">
                      Source: <strong className="text-[#F0D59B]">{workspace.cinema.sourceType}</strong> ·
                      Last updated {formatFetchedAt(workspace.cinema.updatedAt)}
                    </p>
                  )}
                </div>

                {/* Tabs */}
                <div className="flex flex-wrap gap-2 border-b border-white/[0.08] pb-3">
                  {(
                    [
                      { id: 'profile', label: 'Cinema Profile', icon: Building2 },
                      { id: 'showtimes', label: 'Showtimes & Pricing', icon: CalendarClock },
                      {
                        id: 'history',
                        label: `Submission History (${workspace?.submissions.length ?? 0})`,
                        icon: History,
                      },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold transition ${
                        activeTab === id
                          ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                          : 'border-white/10 bg-white/[0.02] text-[#9AA4BC] hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>

                {loadingWorkspace || !workspace ? (
                  <div className="space-y-4">
                    <SkeletonComparisonRow />
                    <SkeletonComparisonRow />
                  </div>
                ) : activeTab === 'profile' ? (
                  <form
                    onSubmit={handleProfileSubmit}
                    className="space-y-5 rounded-3xl border border-white/[0.08] bg-[#0B1020]/85 p-6"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                        {editingSubmissionId
                          ? 'Edit Pending Profile Submission'
                          : 'Submit Cinema Profile Update'}
                      </h3>
                      {editingSubmissionId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSubmissionId(null);
                            populateProfileForm(workspace.cinema);
                          }}
                          className="text-xs text-[#9AA4BC] hover:text-white"
                        >
                          Cancel edit
                        </button>
                      )}
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="text-xs text-[#C6CDE0]">
                        Cinema Name *
                        <input
                          required
                          value={profName}
                          onChange={(e) => setProfName(e.target.value)}
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                      <label className="text-xs text-[#C6CDE0]">
                        Brand / Chain (optional)
                        <input
                          value={profBrand}
                          onChange={(e) => setProfBrand(e.target.value)}
                          placeholder="Leave blank if independent"
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                      <label className="text-xs text-[#C6CDE0]">
                        Locality / Area *
                        <input
                          required
                          value={profArea}
                          onChange={(e) => setProfArea(e.target.value)}
                          placeholder="e.g. DLF CyberHub, Sector 29"
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                      <label className="text-xs text-[#C6CDE0]">
                        Screen Count (optional)
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={profScreenCount}
                          onChange={(e) => setProfScreenCount(e.target.value)}
                          placeholder="Not provided"
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                    </div>

                    <label className="block text-xs text-[#C6CDE0]">
                      Full Address
                      <input
                        value={profAddress}
                        onChange={(e) => setProfAddress(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                      />
                    </label>

                    <div>
                      <span className="text-xs text-[#C6CDE0]">Supported Cinema Formats</span>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {FORMAT_OPTIONS.map((fmt) => {
                          const active = profFormats.includes(fmt);
                          return (
                            <button
                              key={fmt}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleFormat(fmt)}
                              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                                active
                                  ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                                  : 'border-white/10 bg-white/[0.03] text-[#9AA4BC] hover:text-white'
                              }`}
                            >
                              {fmt}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="text-xs text-[#C6CDE0]">
                        Amenities (comma-separated)
                        <input
                          value={profAmenities}
                          onChange={(e) => setProfAmenities(e.target.value)}
                          placeholder="Parking, Wheelchair access"
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                      <label className="text-xs text-[#C6CDE0]">
                        Official Booking URL (HTTPS only)
                        <input
                          type="url"
                          value={profBookingUrl}
                          onChange={(e) => setProfBookingUrl(e.target.value)}
                          placeholder="https://yourcinema.example/book"
                          className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                        />
                      </label>
                    </div>

                    <label className="block text-xs text-[#C6CDE0]">
                      Convenience Fee Note (optional)
                      <input
                        value={profFeeNote}
                        onChange={(e) => setProfFeeNote(e.target.value)}
                        placeholder="e.g. Zero fee at box office; online fee varies by partner"
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                      />
                    </label>

                    <label className="block text-xs text-[#C6CDE0]">
                      Note for CineCompare Reviewer (optional)
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={profNote}
                        onChange={(e) => setProfNote(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                      />
                    </label>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="bg-gold-gradient rounded-full px-6 py-3 text-xs font-semibold text-[#080A12] disabled:opacity-60"
                    >
                      {submitting
                        ? 'Submitting...'
                        : editingSubmissionId
                          ? 'Save Pending Update'
                          : 'Submit Profile for Approval'}
                    </button>
                  </form>
                ) : activeTab === 'showtimes' ? (
                  <div className="space-y-8">
                    <form
                      onSubmit={handleShowtimeSubmit}
                      className="space-y-5 rounded-3xl border border-white/[0.08] bg-[#0B1020]/85 p-6"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                          {editingSubmissionId
                            ? 'Edit Pending Showtime Submission'
                            : stTargetSlotKey
                              ? 'Submit Edit to Existing Showtime'
                              : 'Add New Showtime Submission'}
                        </h3>
                        {(editingSubmissionId || stTargetSlotKey) && (
                          <button
                            type="button"
                            onClick={() => resetShowtimeForm(workspace.availableMovies[0]?.id ?? '')}
                            className="inline-flex items-center gap-1 text-xs text-[#9AA4BC] hover:text-white"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            New showtime instead
                          </button>
                        )}
                      </div>

                      {workspace.availableMovies.length === 0 ? (
                        <DataErrorState
                          title="No provider movies available"
                          message="Ask a CineCompare admin to add movies to the provider catalog before submitting showtimes."
                        />
                      ) : (
                        <>
                          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                            <label className="text-xs text-[#C6CDE0] lg:col-span-2">
                              Movie *
                              <select
                                required
                                value={stMovieId}
                                onChange={(e) => setStMovieId(e.target.value)}
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                {workspace.availableMovies.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.title} ({m.primaryLanguage})
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Language *
                              <input
                                required
                                value={stLanguage}
                                onChange={(e) => setStLanguage(e.target.value)}
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Show Date (IST) *
                              <input
                                type="date"
                                required
                                value={stDate}
                                onChange={(e) => setStDate(e.target.value)}
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Show Time (IST, e.g. 07:30 PM) *
                              <input
                                required
                                value={stTime}
                                onChange={(e) => setStTime(e.target.value)}
                                placeholder="07:30 PM"
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Format *
                              <select
                                value={stFormat}
                                onChange={(e) => setStFormat(e.target.value)}
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                {FORMAT_OPTIONS.map((fmt) => (
                                  <option key={fmt} value={fmt}>
                                    {fmt}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Seat Category *
                              <select
                                value={stSeatTier}
                                onChange={(e) =>
                                  setStSeatTier(e.target.value as PartnerShowtimePayload['seatTier'])
                                }
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                {SEAT_TIER_OPTIONS.map((tier) => (
                                  <option key={tier} value={tier}>
                                    {tier}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Screen Label (optional)
                              <input
                                value={stScreenLabel}
                                onChange={(e) => setStScreenLabel(e.target.value)}
                                placeholder="Audi 2"
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Availability Status
                              <select
                                value={stAvailability}
                                onChange={(e) =>
                                  setStAvailability(e.target.value as AvailabilityStatus)
                                }
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                {AVAILABILITY_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          {/* Honest Pricing Block (Zero Demo GST) */}
                          <div className="rounded-2xl border border-white/[0.08] bg-[#070B16]/85 p-4 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold uppercase tracking-[0.14em] text-[#F0D59B]">
                                Ticket Pricing (No Demo GST Applied)
                              </span>
                              <select
                                aria-label="Pricing completeness"
                                value={stCompleteness}
                                onChange={(e) =>
                                  setStCompleteness(e.target.value as PricingCompleteness)
                                }
                                className="rounded-lg border border-white/12 bg-[#0F1528] px-3 py-1.5 text-xs text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                <option value="base_only">Base price only (fee/tax unknown)</option>
                                <option value="full">Full exact breakdown (base + fee + tax)</option>
                                <option value="none">No pricing available yet</option>
                              </select>
                            </div>

                            {stCompleteness !== 'none' && (
                              <div className="grid gap-4 sm:grid-cols-3">
                                <label className="text-xs text-[#C6CDE0]">
                                  Base Price (₹) *
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    required
                                    value={stBasePrice}
                                    onChange={(e) => setStBasePrice(e.target.value)}
                                    className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                                  />
                                </label>
                                {stCompleteness === 'full' && (
                                  <>
                                    <label className="text-xs text-[#C6CDE0]">
                                      Exact Convenience Fee (₹) *
                                      <input
                                        type="number"
                                        min={0}
                                        step="0.01"
                                        required
                                        value={stFee}
                                        onChange={(e) => setStFee(e.target.value)}
                                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                                      />
                                    </label>
                                    <label className="text-xs text-[#C6CDE0]">
                                      Exact Tax (₹) *
                                      <input
                                        type="number"
                                        min={0}
                                        step="0.01"
                                        required
                                        value={stTax}
                                        onChange={(e) => setStTax(e.target.value)}
                                        className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                                      />
                                    </label>
                                  </>
                                )}
                              </div>
                            )}

                            <label className="block text-xs text-[#C6CDE0]">
                              Fee / Pricing Source Note (optional)
                              <input
                                value={stFeeSourceNote}
                                onChange={(e) => setStFeeSourceNote(e.target.value)}
                                placeholder="e.g. Box office rate; online fees set by partner"
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                          </div>

                          <div className="grid gap-4 sm:grid-cols-2">
                            <label className="text-xs text-[#C6CDE0]">
                              Official Booking URL (HTTPS only)
                              <input
                                type="url"
                                value={stBookingUrl}
                                onChange={(e) => setStBookingUrl(e.target.value)}
                                placeholder="https://yourcinema.example/book/show"
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              />
                            </label>
                            <label className="text-xs text-[#C6CDE0]">
                              Schedule Status
                              <select
                                value={stScheduleStatus}
                                onChange={(e) =>
                                  setStScheduleStatus(e.target.value as 'scheduled' | 'cancelled')
                                }
                                className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                <option value="scheduled">Scheduled</option>
                                <option value="cancelled">Cancelled</option>
                              </select>
                            </label>
                          </div>

                          <label className="block text-xs text-[#C6CDE0]">
                            Note for CineCompare Reviewer (optional)
                            <textarea
                              rows={2}
                              maxLength={500}
                              value={stNote}
                              onChange={(e) => setStNote(e.target.value)}
                              className="mt-1.5 w-full rounded-xl border border-white/12 bg-[#0F1528] px-3.5 py-2.5 text-sm text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                            />
                          </label>

                          <button
                            type="submit"
                            disabled={submitting}
                            className="bg-gold-gradient rounded-full px-6 py-3 text-xs font-semibold text-[#080A12] disabled:opacity-60"
                          >
                            {submitting
                              ? 'Submitting...'
                              : editingSubmissionId
                                ? 'Save Pending Showtime'
                                : 'Submit Showtime for Approval'}
                          </button>
                        </>
                      )}
                    </form>

                    {/* Existing Approved Partner Showtimes */}
                    <div className="space-y-3">
                      <h3 className="font-display text-xl font-semibold text-[#F5F6FA]">
                        Approved Partner Showtimes ({workspace.approvedShowtimes.length})
                      </h3>
                      {workspace.approvedShowtimes.length === 0 ? (
                        <p className="rounded-2xl border border-dashed border-white/12 px-5 py-10 text-center text-sm text-[#8E98B2]">
                          No approved partner showtimes published for this cinema yet.
                        </p>
                      ) : (
                        <div className="grid gap-3 md:grid-cols-2">
                          {workspace.approvedShowtimes.map((slot) => (
                            <article
                              key={slot.slotKey}
                              className="flex flex-col justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#0B1020]/80 p-4"
                            >
                              <div>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <h4 className="font-semibold text-[#F5F6FA]">
                                    {slot.movieTitle ?? 'Movie'}
                                  </h4>
                                  <AvailabilityBadge
                                    status={slot.availability}
                                    compact
                                    isDemo={false}
                                  />
                                </div>
                                <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[#A4ADC2]">
                                  <Clock className="h-3.5 w-3.5 text-[#D4AF5F]" />
                                  {slot.showDate} · {slot.displayTime} · {slot.language} ·{' '}
                                  {slot.format} · {slot.seatTier}
                                </p>
                                <p className="mt-2 text-xs text-[#C6CDE0]">
                                  Base: {formatPaiseDisplay(slot.pricing?.basePricePaise)} · Fee:{' '}
                                  {formatPaiseDisplay(slot.pricing?.convenienceFeePaise)} · Tax:{' '}
                                  {formatPaiseDisplay(slot.pricing?.taxPaise)} · Final:{' '}
                                  <strong className="text-[#F0D59B]">
                                    {formatPaiseDisplay(slot.pricing?.finalPayablePaise)}
                                  </strong>
                                </p>
                              </div>
                              <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                                <span className="text-[10.5px] text-[#7D87A0]">
                                  Updated {formatFetchedAt(slot.fetchedAt) ?? '—'}
                                </span>
                                <div className="flex items-center gap-2">
                                  {sanitizeHttpsUrl(slot.bookingUrl) && (
                                    <a
                                      href={sanitizeHttpsUrl(slot.bookingUrl)!}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[11px] text-[#F0D59B] hover:underline"
                                    >
                                      Link <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => startEditApprovedShowtime(slot)}
                                    className="inline-flex items-center gap-1 rounded-full border border-white/12 px-3 py-1 text-[11px] font-medium text-[#D2D8E6] hover:border-[#D4AF5F]/50"
                                  >
                                    <Pencil className="h-3 w-3" />
                                    Propose edit
                                  </button>
                                </div>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* Submission History */
                  <div className="space-y-3">
                    {workspace.submissions.length === 0 ? (
                      <p className="rounded-2xl border border-dashed border-white/12 px-5 py-12 text-center text-sm text-[#8E98B2]">
                        No submissions yet for this cinema.
                      </p>
                    ) : (
                      workspace.submissions.map((sub) => (
                        <article
                          key={sub.id}
                          className="rounded-2xl border border-white/[0.08] bg-[#0B1020]/85 p-5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${statusBadgeClass(sub.status)}`}
                              >
                                {sub.status}
                              </span>
                              <span className="text-sm font-semibold text-[#F5F6FA]">
                                {sub.submissionType === 'cinema_profile'
                                  ? 'Cinema Profile Update'
                                  : 'Showtime Submission'}
                              </span>
                              {sub.targetSlotKey && (
                                <span className="text-[11px] text-[#7D87A0]">
                                  {sub.targetSlotKey}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-[11px] text-[#8E98B2]">
                                Submitted {formatFetchedAt(sub.createdAt) ?? '—'}
                              </span>
                              {sub.status === 'pending' && (
                                <button
                                  type="button"
                                  onClick={() => startEditPendingSubmission(sub)}
                                  className="inline-flex items-center gap-1 rounded-full border border-[#D4AF5F]/40 px-3 py-1 text-[11px] font-medium text-[#F0D59B] hover:bg-[#D4AF5F]/15"
                                >
                                  <Pencil className="h-3 w-3" />
                                  Edit pending
                                </button>
                              )}
                            </div>
                          </div>
                          {sub.partnerNote && (
                            <p className="mt-2 text-xs text-[#C6CDE0]">
                              <strong className="text-[#9AA4BC]">Your note:</strong> {sub.partnerNote}
                            </p>
                          )}
                          {sub.reviewNote && (
                            <p className="mt-2 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2 text-xs text-[#E2E7F2]">
                              <strong className="text-[#F0D59B]">Reviewer note:</strong>{' '}
                              {sub.reviewNote}
                            </p>
                          )}
                          {sub.reviewedAt && (
                            <p className="mt-2 text-[10.5px] text-[#7D87A0]">
                              Reviewed {formatFetchedAt(sub.reviewedAt)}
                              {sub.reviewedByName ? ` by ${sub.reviewedByName}` : ''}
                            </p>
                          )}
                        </article>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
