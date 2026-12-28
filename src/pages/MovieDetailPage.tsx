import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  Bookmark,
  Calendar,
  Check,
  Info,
  LayoutGrid,
  List,
  MapPin,
  Plus,
  Star,
  Ticket,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { MoviePoster } from '../components/movie/MoviePoster';
import { AvailabilityBadge } from '../components/compare/AvailabilityBadge';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { DetectedLocationBanner } from '../components/ui/DetectedLocationBanner';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SourceAttribution } from '../components/ui/SourceAttribution';
import { useLocation } from '../context/LocationContext';
import { useCompare } from '../context/CompareContext';
import { useWatchlist } from '../context/WatchlistContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import { getTodayIstDateKey } from '../utils/dates';
import { isMovieInCity } from '../utils/movieDiscovery';
import type {
  DateOption,
  Movie,
  SelectedComparisonItem,
  ShowtimeOffer,
  ShowtimeSlot,
} from '../types/cinecompare';
import { formatDistanceKm, formatInr, formatRuntime } from '../utils/format';
import { sanitizeHttpsUrl } from '../utils/source';

type SortOption = 'lowest_total' | 'nearest' | 'lowest_fee';
type ViewMode = 'cards' | 'table';

export function MovieDetailPage() {
  const { slug } = useParams();
  const {
    selectedCity,
    selectedLocality,
    displayLocationLabel,
    activeDistanceOrigin,
    openLocationModal,
  } = useLocation();
  const { isSelected, toggleItem, openSummaryDrawer } = useCompare();
  const { isMovieSaved, toggleMovie } = useWatchlist();

  const [movie, setMovie] = useState<Movie | null>(null);
  const [dates, setDates] = useState<DateOption[]>([]);
  const [dateKey, setDateKey] = useState(() => getTodayIstDateKey());
  const [language, setLanguage] = useState<string>('');
  const [offers, setOffers] = useState<ShowtimeOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [sortBy, setSortBy] = useState<SortOption>('lowest_total');
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [activeSlotMap, setActiveSlotMap] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    Promise.all([
      activeAdapter.getDates({ signal: controller.signal }),
      slug
        ? activeAdapter.getMovieBySlug(slug, { cityId: selectedCity.id, signal: controller.signal })
        : undefined,
    ])
      .then(([d, found]) => {
        if (controller.signal.aborted) return;
        setDates(d);
        if (d.length > 0) {
          setDateKey((prev) => (d.some((opt) => opt.key === prev) ? prev : d[0].key));
        }
        if (found) {
          setMovie(found);
          setLanguage(found.primaryLanguage);
        } else {
          setMovie(null);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load movie details.');
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [slug, selectedCity.id, retryCount]);

  useEffect(() => {
    if (!movie) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(async () => {
      try {
        const next = await activeAdapter.getShowtimeOffers({
          movieId: movie.id,
          cityId: selectedCity.id,
          dateKey,
          language,
          locality: selectedLocality,
          coordinates: activeDistanceOrigin.coordinates,
          originLabel: activeDistanceOrigin.originLabel,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setOffers(next);
        // Pre-select each cinema's lowest-final-price slot for instant comparison clarity
        const map: Record<string, string> = {};
        next.forEach((offer) => {
          const cheapest = [...offer.showtimes].sort(
            (a, b) =>
              (a.finalPayableInr ?? Number.MAX_SAFE_INTEGER) -
              (b.finalPayableInr ?? Number.MAX_SAFE_INTEGER)
          )[0];
          if (cheapest) map[offer.id] = cheapest.id;
        });
        setActiveSlotMap(map);
        setLoading(false);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load demo showtimes.');
        setLoading(false);
      }
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    movie,
    selectedCity.id,
    selectedLocality,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    dateKey,
    language,
    retryCount,
  ]);

  const sortedOffers = useMemo(() => {
    return [...offers].sort((a, b) => {
      const slotA = a.showtimes.find((s) => s.id === activeSlotMap[a.id]) ?? a.showtimes[0];
      const slotB = b.showtimes.find((s) => s.id === activeSlotMap[b.id]) ?? b.showtimes[0];
      if (sortBy === 'nearest') {
        const distA = Number.isFinite(a.distanceKm) ? a.distanceKm : Number.MAX_SAFE_INTEGER;
        const distB = Number.isFinite(b.distanceKm) ? b.distanceKm : Number.MAX_SAFE_INTEGER;
        return distA - distB;
      }
      if (sortBy === 'lowest_fee') {
        return (
          (slotA?.convenienceFeeInr ?? Number.MAX_SAFE_INTEGER) -
          (slotB?.convenienceFeeInr ?? Number.MAX_SAFE_INTEGER)
        );
      }
      return (
        (slotA?.finalPayableInr ?? Number.MAX_SAFE_INTEGER) -
        (slotB?.finalPayableInr ?? Number.MAX_SAFE_INTEGER)
      );
    });
  }, [offers, activeSlotMap, sortBy]);

  const globalLowestTotal = useMemo(() => {
    const totals = sortedOffers
      .map((o) => {
        const s = o.showtimes.find((x) => x.id === activeSlotMap[o.id]) ?? o.showtimes[0];
        return s?.finalPayableInr ?? null;
      })
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (totals.length === 0) return null;
    return Math.min(...totals);
  }, [sortedOffers, activeSlotMap]);

  const buildSelectedItem = (offer: ShowtimeOffer, slot: ShowtimeSlot): SelectedComparisonItem => ({
    key: `${offer.id}:${slot.id}`,
    movieId: movie!.id,
    movieTitle: movie!.title,
    moviePosterUrl: movie!.posterUrl,
    movieSlug: movie!.slug,
    language: offer.language,
    cinemaId: offer.cinemaId,
    cinemaName: offer.cinemaName,
    cinemaArea: offer.cinemaArea,
    cityId: offer.cityId,
    distanceKm: offer.distanceKm,
    dateKey: offer.dateKey,
    slot,
    isDemo: offer.sourceMeta?.isDemo ?? offer.isDemo,
    sourceMeta: offer.sourceMeta,
  });

  if (!movie && !loading) {
    return (
      <PageTransition>
        <div className="mx-auto max-w-4xl px-4 py-32 text-center">
          {error ? (
            <DataErrorState
              title="Could not load movie details"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          ) : (
            <>
              <h1 className="font-display text-3xl text-[#F5F6FA]">Movie not found</h1>
              <Link
                to="/movies"
                className="bg-gold-gradient mt-6 inline-flex rounded-full px-6 py-3 text-sm font-semibold text-[#080A12]"
              >
                Back to Explore Movies
              </Link>
            </>
          )}
        </div>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      {movie && (
        <>
          {/* Cinematic Header */}
          <section className="relative overflow-hidden border-b border-white/[0.07] bg-[#05060A] pb-12 pt-28 lg:pt-32">
            {movie.backdropUrl ? (
              <img
                src={movie.backdropUrl}
                alt=""
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${
                  movie.heroLayout === 'widescreen' ? 'opacity-35' : 'scale-110 opacity-20 blur-2xl'
                }`}
              />
            ) : (
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `radial-gradient(circle at 70% 35%, ${movie.accentColor}28 0%, #05060A 68%)`,
                }}
                aria-hidden="true"
              />
            )}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#06070B] via-[#06070B]/75 to-[#06070B]/60" />

            <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <Link
                to="/movies"
                className="inline-flex items-center gap-2 text-xs font-medium text-[#A4ADC2] transition hover:text-[#F0D59B]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Movies
              </Link>

              <div className="mt-6 flex flex-col gap-8 md:flex-row md:items-end">
                <div className="aspect-[2/3] w-44 shrink-0 overflow-hidden rounded-2xl border border-white/15 shadow-[0_24px_60px_rgba(0,0,0,0.85)] sm:w-52">
                  <MoviePoster movie={movie} />
                </div>

                <div className="flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider ${
                        movie.releaseStatus === 'coming_soon'
                          ? 'border-sky-300/35 bg-sky-400/12 text-sky-200'
                          : 'border-[#D4AF5F]/35 bg-[#D4AF5F]/12 text-[#F0D59B]'
                      }`}
                    >
                      {movie.releaseStatus === 'coming_soon' ? 'Coming Soon' : 'Now Showing'}
                    </span>
                    {movie.rating !== null ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 px-2.5 py-1 text-xs font-semibold text-[#F0D59B]">
                        <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
                        <span className="tabular-nums">{movie.rating.toFixed(1)}</span>
                      </span>
                    ) : (
                      <span className="rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs text-[#9AA4BC]">
                        Rating pending (demo)
                      </span>
                    )}
                    <span className="rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-xs text-[#D2D8E6]">
                      {movie.certification ?? 'Unverified'}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-xs text-[#D2D8E6]">
                      <Calendar className="h-3 w-3 text-[#D4AF5F]" />
                      {movie.releaseDateLabel}
                    </span>
                    <span className="rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-xs tabular-nums text-[#D2D8E6]">
                      {formatRuntime(movie.durationMinutes)}
                    </span>
                    <span className="rounded-full border border-[#D4AF5F]/25 bg-[#D4AF5F]/[0.07] px-2.5 py-1 text-[11px] font-medium text-[#D8CFAF]">
                      {(movie.sourceMeta?.isDemo ?? movie.isDemo)
                        ? 'DEMO DATA'
                        : movie.sourceMeta?.providerName ?? 'PROVIDER DATA'}
                    </span>
                    {!(movie.sourceMeta?.isDemo ?? movie.isDemo) && movie.sourceMeta?.isStale && (
                      <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A]">
                        Stale data
                      </span>
                    )}
                  </div>

                  <h1 className="mt-4 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl lg:text-6xl">
                    {movie.title}
                  </h1>
                  <p className="mt-2 font-display text-lg italic text-[#D8C59B]">
                    &ldquo;{movie.tagline}&rdquo;
                  </p>
                  <p className="mt-4 max-w-2xl text-sm leading-relaxed text-[#B2BCD2]">
                    {movie.synopsis}
                  </p>

                  <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-xs text-[#949FB6]">
                    <span>
                      <strong className="text-[#D2D8E6]">Languages:</strong>{' '}
                      {movie.languages.join(', ')}
                    </span>
                    <span>
                      <strong className="text-[#D2D8E6]">Genres:</strong> {movie.genres.join(', ')}
                    </span>
                    <span>
                      <strong className="text-[#D2D8E6]">Director (Demo):</strong> {movie.director}
                    </span>
                    <span>
                      <strong className="text-[#D2D8E6]">Cast (Illustrative Demo):</strong>{' '}
                      {movie.cast.join(', ')}
                    </span>
                  </div>

                  <div className="mt-7 flex flex-wrap items-center gap-3">
                    <a
                      href="#showtimes"
                      className="bg-gold-gradient inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold text-[#080A12] shadow-[0_12px_30px_-10px_rgba(212,175,95,0.6)] transition hover:-translate-y-0.5"
                    >
                      <Ticket className="h-4 w-4" />
                      {movie.releaseStatus === 'coming_soon' ? 'Release Info' : 'Find Showtimes'}
                    </a>
                    <button
                      type="button"
                      onClick={() => toggleMovie(movie.slug)}
                      aria-pressed={isMovieSaved(movie.slug)}
                      title={
                        isMovieSaved(movie.slug)
                          ? 'Saved on this device (click to remove)'
                          : 'Save on this device'
                      }
                      className={`glass-panel inline-flex items-center gap-2 rounded-full px-5 py-3 text-xs font-semibold transition ${
                        isMovieSaved(movie.slug)
                          ? 'border-[#D4AF5F]/65 bg-[#D4AF5F]/18 text-[#F0D59B]'
                          : 'text-[#F5F6FA] hover:border-[#D4AF5F]/50'
                      }`}
                    >
                      <Bookmark
                        className={`h-3.5 w-3.5 ${isMovieSaved(movie.slug) ? 'fill-[#D4AF5F] text-[#D4AF5F]' : 'text-[#D4AF5F]'}`}
                      />
                      {isMovieSaved(movie.slug) ? 'Saved on Device' : 'Save Movie'}
                    </button>
                    <button
                      type="button"
                      onClick={openLocationModal}
                      className="glass-panel inline-flex items-center gap-2 rounded-full px-5 py-3 text-xs font-semibold text-[#F5F6FA] transition hover:border-[#D4AF5F]/50"
                    >
                      <MapPin className="h-3.5 w-3.5 text-[#D4AF5F]" />
                      {displayLocationLabel}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Showtime & Price Comparison Workspace */}
          <section
            id="showtimes"
            className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16"
          >
            <DetectedLocationBanner className="mb-4" />

            {movie.releaseStatus === 'coming_soon' ? (
              <div className="rounded-3xl border border-sky-300/25 bg-[#0A1324]/80 p-8 text-center sm:p-12">
                <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-300/30 bg-sky-400/12 text-sky-200">
                  <Calendar className="h-5 w-5" />
                </span>
                <h2 className="mt-5 font-display text-3xl font-semibold text-[#F5F6FA]">
                  Coming Soon — {movie.releaseDateLabel}
                </h2>
                <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-[#A4ADC2]">
                  <strong>{movie.title}</strong> is marked as an upcoming illustrative demo release.
                  Showtimes and final ticket totals are not generated yet because CineCompare never
                  invents fake bookings for unreleased films.
                </p>
                <div className="mt-7 flex flex-wrap justify-center gap-3">
                  <Link
                    to="/movies?status=now_showing"
                    className="bg-gold-gradient rounded-full px-6 py-3 text-xs font-semibold text-[#080A12]"
                  >
                    Browse Now Showing
                  </Link>
                  <Link
                    to="/movies"
                    className="rounded-full border border-white/12 bg-white/[0.04] px-6 py-3 text-xs font-semibold text-[#F5F6FA]"
                  >
                    Explore All Movies
                  </Link>
                </div>
              </div>
            ) : !isMovieInCity(movie, selectedCity.id) ? (
              <div className="rounded-3xl border border-amber-400/25 bg-[#121424]/80 p-8 text-center sm:p-12">
                <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-400/12 text-[#FBBF24]">
                  <MapPin className="h-5 w-5" />
                </span>
                <h2 className="mt-5 font-display text-3xl font-semibold text-[#F5F6FA]">
                  Not Listed in {selectedCity.name} (Demo)
                </h2>
                <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-[#A4ADC2]">
                  In our illustrative demo catalog, <strong>{movie.title}</strong> is currently
                  shown in selected cities only. Your chosen location has not been changed — you can
                  switch demo city manually to inspect sample showtimes.
                </p>
                <button
                  type="button"
                  onClick={openLocationModal}
                  className="bg-gold-gradient mt-7 rounded-full px-6 py-3 text-xs font-semibold text-[#080A12]"
                >
                  Change Demo City
                </button>
              </div>
            ) : (
              <>
            {/* Demo honesty banner */}
            <div className="mb-8 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/22 bg-[#D4AF5F]/[0.05] px-4 py-3 text-xs leading-relaxed text-[#CFC6B0]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
              <span>
                Showing <strong className="text-[#F0D59B]">illustrative demo prices</strong> in{' '}
                {displayLocationLabel} (distances from{' '}
                <strong>{activeDistanceOrigin.originLabel}</strong>). Base prices, convenience
                fees, 18% demo fee taxes, and availability labels are simulated samples — not live
                feeds or partner integrations. Click <strong>Compare</strong> on multiple venues to
                inspect them side-by-side.
              </span>
            </div>

            {/* Date & Language Strip */}
            <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {dates.map((d) => {
                  const active = d.key === dateKey;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => setDateKey(d.key)}
                      className={`relative flex shrink-0 flex-col items-center rounded-2xl border px-4 py-2.5 transition ${
                        active
                          ? 'border-[#D4AF5F] bg-gold-gradient text-[#080A12] shadow-[0_8px_24px_-8px_rgba(212,175,95,0.65)]'
                          : 'border-white/10 bg-white/[0.025] text-[#C6CDE0] hover:border-white/25'
                      }`}
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wider opacity-80">
                        {d.dayLabel}
                      </span>
                      <span className="tabular-nums text-base font-bold">{d.dateNum}</span>
                      <span className="text-[10px] opacity-80">{d.monthLabel}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={openLocationModal}
                  className="inline-flex max-w-[230px] items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-[#E2E7F2] hover:border-[#D4AF5F]/50"
                >
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
                  <span className="truncate">{displayLocationLabel}</span>
                </button>

                <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1">
                  {movie.languages.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setLanguage(lang)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                        language === lang
                          ? 'bg-[#D4AF5F]/20 text-[#F0D59B]'
                          : 'text-[#8E98B2] hover:text-white'
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Sort & View Controls */}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#8E98B2]">Sort by:</span>
                {(
                  [
                    ['lowest_total', 'Lowest Final Total'],
                    ['lowest_fee', 'Lowest Fee'],
                    ['nearest', 'Nearest'],
                  ] as Array<[SortOption, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSortBy(key)}
                    className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      sortBy === key
                        ? 'border-[#D4AF5F]/55 bg-[#D4AF5F]/14 text-[#F0D59B]'
                        : 'border-white/10 text-[#9AA4BC] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1">
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  aria-label="Card comparison view"
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                    viewMode === 'cards' ? 'bg-[#D4AF5F]/20 text-[#F0D59B]' : 'text-[#8E98B2]'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  Cards
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  aria-label="Table comparison view"
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                    viewMode === 'table' ? 'bg-[#D4AF5F]/20 text-[#F0D59B]' : 'text-[#8E98B2]'
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                  Table
                </button>
              </div>
            </div>

            {/* Comparison Content */}
            <div className="mt-6">
              {loading ? (
                <div className="space-y-4">
                  {[0, 1, 2, 3].map((i) => (
                    <SkeletonComparisonRow key={i} />
                  ))}
                </div>
              ) : error ? (
                <DataErrorState
                  title="Could not load showtime comparisons"
                  message={error}
                  onRetry={() => setRetryCount((n) => n + 1)}
                />
              ) : viewMode === 'cards' ? (
                <div className="space-y-4">
                  <AnimatePresence mode="popLayout">
                    {sortedOffers.map((offer) => {
                      const activeSlot =
                        offer.showtimes.find((s) => s.id === activeSlotMap[offer.id]) ??
                        offer.showtimes[0];
                      if (!activeSlot) return null;
                      const compareItem = buildSelectedItem(offer, activeSlot);
                      const pinned = isSelected(compareItem.key);
                      const offerIsDemo = offer.sourceMeta?.isDemo ?? offer.isDemo;
                      const isLowest =
                        globalLowestTotal !== null &&
                        activeSlot.finalPayableInr !== null &&
                        activeSlot.finalPayableInr === globalLowestTotal;
                      const safeBookingUrl = !offerIsDemo
                        ? sanitizeHttpsUrl(activeSlot.bookingUrl)
                        : null;
                      const distanceLabel = formatDistanceKm(offer.distanceKm);

                      return (
                        <motion.article
                          layout
                          key={offer.id}
                          initial={{ opacity: 0, y: 14 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                          className={`rounded-3xl border p-5 transition-colors sm:p-6 ${
                            isLowest
                              ? 'border-[#D4AF5F]/50 bg-gradient-to-br from-[#161D33] via-[#101629] to-[#0C1120] shadow-[0_0_38px_-16px_rgba(212,175,95,0.32)]'
                              : 'card-surface'
                          }`}
                        >
                          <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                            {/* Cinema info */}
                            <div className="lg:col-span-4">
                              <div className="flex flex-wrap items-center gap-2">
                                {isLowest && (
                                  <span className="rounded-full bg-gold-gradient px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#080A12]">
                                    {offerIsDemo ? 'Lowest Demo Total' : 'Lowest Total'}
                                  </span>
                                )}
                                {offer.isInSelectedLocality && (
                                  <span className="rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/15 px-2.5 py-0.5 text-[10px] font-semibold text-[#F0D59B]">
                                    In {offer.cinemaArea}
                                  </span>
                                )}
                                {!offerIsDemo && offer.sourceMeta?.isStale && (
                                  <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[10px] font-semibold text-[#FDE68A]">
                                    Stale data
                                  </span>
                                )}
                                <AvailabilityBadge
                                  status={activeSlot.availability}
                                  compact
                                  isDemo={offerIsDemo}
                                />
                              </div>
                              <Link
                                to={`/cinemas/${offer.cinemaId}`}
                                className="mt-2.5 block font-display text-2xl font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                              >
                                {offer.cinemaName}
                              </Link>
                              <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-[#9AA4BC]">
                                <MapPin className="h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
                                {offer.cinemaArea}
                                {distanceLabel ? (
                                  <>
                                    {' '}·{' '}
                                    <span className="tabular-nums font-medium text-[#D2D8E6]">
                                      {distanceLabel}
                                    </span>
                                  </>
                                ) : null}
                                <span aria-hidden="true">•</span>
                                <span>
                                  {offerIsDemo
                                    ? 'Demo Venue'
                                    : offer.sourceMeta?.providerName ?? offer.providerName ?? 'Provider Venue'}
                                </span>
                              </p>
                              {offer.distanceOriginLabel && (
                                <p className="mt-0.5 text-[10.5px] text-[#7D87A0]">
                                  Distance from {offer.distanceOriginLabel}
                                </p>
                              )}
                              {!offerIsDemo && (
                                <SourceAttribution sourceMeta={offer.sourceMeta} className="mt-1.5" />
                              )}
                            </div>

                            {/* Showtimes */}
                            <div className="lg:col-span-4">
                              <p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.16em] text-[#7D87A0]">
                                Pick a demo showtime
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {offer.showtimes.map((slot) => {
                                  const selected = slot.id === activeSlot.id;
                                  return (
                                    <button
                                      key={slot.id}
                                      type="button"
                                      onClick={() =>
                                        setActiveSlotMap((prev) => ({
                                          ...prev,
                                          [offer.id]: slot.id,
                                        }))
                                      }
                                      className={`rounded-xl border px-3 py-2 text-left transition ${
                                        selected
                                          ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F5F6FA]'
                                          : 'border-white/10 bg-white/[0.025] text-[#A4ADC2] hover:border-white/25 hover:text-white'
                                      }`}
                                    >
                                      <span className="tabular-nums block text-xs font-semibold">
                                        {slot.time}
                                      </span>
                                      <span className="block text-[10px] text-[#9AA4BC]">
                                        {slot.format} ·{' '}
                                        <span className="tabular-nums text-[#F0D59B]">
                                          {formatInr(slot.finalPayableInr)}
                                        </span>
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Price breakdown & actions */}
                            <div className="flex flex-col gap-4 border-t border-white/[0.07] pt-4 lg:col-span-4 lg:items-end lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
                              <div className="flex w-full items-baseline justify-between gap-4 lg:justify-end">
                                <div className="space-y-0.5 text-xs text-[#9AA4BC] lg:text-right">
                                  <p className="tabular-nums">
                                    Base {formatInr(activeSlot.basePriceInr)}
                                  </p>
                                  <p className="tabular-nums text-[#B4BED4]">
                                    Fee{' '}
                                    {activeSlot.convenienceFeeInr !== null
                                      ? `+${formatInr(activeSlot.convenienceFeeInr)}`
                                      : 'Not provided'}
                                  </p>
                                  <p className="tabular-nums text-[#9AA4BC]">
                                    Tax{' '}
                                    {activeSlot.taxesInr !== null
                                      ? `+${formatInr(activeSlot.taxesInr)}${offerIsDemo ? ' (demo)' : ''}`
                                      : 'Not provided'}
                                  </p>
                                </div>
                                <div className="text-right">
                                  <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#D4AF5F]">
                                    Final Payable
                                  </p>
                                  <p className="tabular-nums font-display text-3xl font-semibold leading-none text-gold-gradient">
                                    {formatInr(activeSlot.finalPayableInr)}
                                  </p>
                                  {!offerIsDemo &&
                                    activeSlot.pricingCompleteness &&
                                    activeSlot.pricingCompleteness !== 'full' && (
                                      <p className="mt-1 text-[10.5px] text-[#9AA4BC]">
                                        {activeSlot.pricingDetails?.feeSourceNote ??
                                          (activeSlot.pricingCompleteness === 'base_only'
                                            ? 'Base price only'
                                            : 'Pricing unavailable')}
                                      </p>
                                    )}
                                </div>
                              </div>

                              <div className="flex w-full flex-wrap gap-2.5 lg:justify-end">
                                {safeBookingUrl && (
                                  <a
                                    href={safeBookingUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex flex-1 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] px-4 py-2.5 text-xs font-semibold text-[#D2D8E6] transition hover:border-[#D4AF5F]/45 hover:text-[#F0D59B] lg:flex-none"
                                  >
                                    Partner
                                  </a>
                                )}
                                <button
                                  type="button"
                                  onClick={() => toggleItem(compareItem)}
                                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold transition lg:flex-none ${
                                    pinned
                                      ? 'border-[#D4AF5F] bg-[#D4AF5F]/18 text-[#F0D59B]'
                                      : 'border-white/12 bg-white/[0.04] text-[#D2D8E6] hover:border-[#D4AF5F]/45 hover:text-[#F0D59B]'
                                  }`}
                                >
                                  {pinned ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                                  {pinned ? 'Added' : 'Compare'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openSummaryDrawer(compareItem)}
                                  className="bg-gold-gradient inline-flex flex-1 items-center justify-center rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12] shadow-[0_8px_22px_-8px_rgba(212,175,95,0.6)] transition lg:flex-none"
                                >
                                  {offerIsDemo ? 'Select (Demo)' : 'Inspect'}
                                </button>
                              </div>
                            </div>
                          </div>
                        </motion.article>
                      );
                    })}
                  </AnimatePresence>
                </div>
              ) : (
                /* Clean Responsive Table View */
                <div className="overflow-x-auto rounded-3xl border border-white/[0.08] bg-[#0B1020]/90">
                  <table className="w-full min-w-[860px] text-left text-sm">
                    <thead className="border-b border-white/[0.08] bg-white/[0.02] text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8E98B2]">
                      <tr>
                        <th className="px-5 py-4">Demo Cinema</th>
                        <th className="px-4 py-4">Distance</th>
                        <th className="px-4 py-4">Showtime</th>
                        <th className="px-4 py-4 text-right">Base</th>
                        <th className="px-4 py-4 text-right">Fee</th>
                        <th className="px-4 py-4 text-right">Taxes</th>
                        <th className="px-4 py-4 text-right text-[#F0D59B]">Final Payable</th>
                        <th className="px-4 py-4">Availability</th>
                        <th className="px-5 py-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {sortedOffers.map((offer) => {
                        const activeSlot =
                          offer.showtimes.find((s) => s.id === activeSlotMap[offer.id]) ??
                          offer.showtimes[0];
                        if (!activeSlot) return null;
                        const compareItem = buildSelectedItem(offer, activeSlot);
                        const pinned = isSelected(compareItem.key);
                        const offerIsDemo = offer.sourceMeta?.isDemo ?? offer.isDemo;
                        const distanceLabel = formatDistanceKm(offer.distanceKm);
                        const isLowest =
                          globalLowestTotal !== null &&
                          activeSlot.finalPayableInr !== null &&
                          activeSlot.finalPayableInr === globalLowestTotal;
                        return (
                          <tr
                            key={offer.id}
                            className={`transition hover:bg-white/[0.03] ${
                              isLowest ? 'bg-[#D4AF5F]/[0.05]' : ''
                            }`}
                          >
                            <td className="px-5 py-4">
                              <Link
                                to={`/cinemas/${offer.cinemaId}`}
                                className="font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                              >
                                {offer.cinemaName}
                              </Link>
                              <p className="text-xs text-[#8E98B2]">
                                {offer.cinemaArea}
                                {isLowest && (
                                  <span className="ml-2 rounded-full bg-gold-gradient px-1.5 py-0.5 text-[9px] font-bold uppercase text-[#080A12]">
                                    {offerIsDemo ? 'Lowest Demo' : 'Lowest'}
                                  </span>
                                )}
                              </p>
                            </td>
                            <td className="tabular-nums px-4 py-4 text-xs text-[#A4ADC2]">
                              {distanceLabel ?? '—'}
                            </td>
                            <td className="px-4 py-4">
                              <select
                                aria-label={`Select showtime for ${offer.cinemaName}`}
                                value={activeSlot.id}
                                onChange={(e) =>
                                  setActiveSlotMap((prev) => ({
                                    ...prev,
                                    [offer.id]: e.target.value,
                                  }))
                                }
                                className="rounded-xl border border-white/12 bg-[#11172A] px-2.5 py-1.5 text-xs text-[#F5F6FA] focus:border-[#D4AF5F] focus:outline-none"
                              >
                                {offer.showtimes.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.time} · {s.format}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="tabular-nums px-4 py-4 text-right text-xs text-[#C6CDE0]">
                              {formatInr(activeSlot.basePriceInr)}
                            </td>
                            <td className="tabular-nums px-4 py-4 text-right text-xs text-[#A4ADC2]">
                              {activeSlot.convenienceFeeInr !== null
                                ? `+${formatInr(activeSlot.convenienceFeeInr)}`
                                : 'Not provided'}
                            </td>
                            <td className="tabular-nums px-4 py-4 text-right text-xs text-[#9AA4BC]">
                              {activeSlot.taxesInr !== null
                                ? `+${formatInr(activeSlot.taxesInr)}`
                                : 'Not provided'}
                            </td>
                            <td className="tabular-nums px-4 py-4 text-right font-display text-xl font-semibold text-gold-gradient">
                              {formatInr(activeSlot.finalPayableInr)}
                            </td>
                            <td className="px-4 py-4">
                              <AvailabilityBadge
                                status={activeSlot.availability}
                                compact
                                isDemo={offerIsDemo}
                              />
                            </td>
                            <td className="px-5 py-4 text-right">
                              <div className="inline-flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => toggleItem(compareItem)}
                                  className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                                    pinned
                                      ? 'border-[#D4AF5F] bg-[#D4AF5F]/15 text-[#F0D59B]'
                                      : 'border-white/12 text-[#C6CDE0]'
                                  }`}
                                >
                                  {pinned ? 'Added' : 'Compare'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openSummaryDrawer(compareItem)}
                                  className="bg-gold-gradient rounded-full px-3.5 py-1.5 text-xs font-semibold text-[#080A12]"
                                >
                                  Select
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
              </>
            )}
          </section>
        </>
      )}
    </PageTransition>
  );
}
