import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BadgeCheck,
  Bookmark,
  Calendar,
  ExternalLink,
  Info,
  MapPin,
  Ticket,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { ShowtimeCard } from '../components/cinema/ShowtimeCard';
import { MoviePoster } from '../components/movie/MoviePoster';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SourceAttribution } from '../components/ui/SourceAttribution';
import { useLocation } from '../context/LocationContext';
import { useWatchlist } from '../context/WatchlistContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import type { Cinema, CinemaShowtimeEntry, DateOption } from '../types/cinecompare';
import { buildDirectionsUrl, formatDemoAddress } from '../utils/cinemaDiscovery';
import { getTodayIstDateKey } from '../utils/dates';

export function CinemaDetailPage() {
  const { id } = useParams();
  const { cities, selectedCity, activeDistanceOrigin } = useLocation();
  const { isCinemaSaved, toggleCinema } = useWatchlist();

  const [cinema, setCinema] = useState<Cinema | null>(null);
  const [dates, setDates] = useState<DateOption[]>([]);
  const [dateKey, setDateKey] = useState(() => getTodayIstDateKey());
  const [showtimes, setShowtimes] = useState<CinemaShowtimeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    activeAdapter
      .getDates({ signal: controller.signal })
      .then((d) => {
        if (controller.signal.aborted) return;
        setDates(d);
        if (d.length > 0) {
          setDateKey((prev) => (d.some((opt) => opt.key === prev) ? prev : d[0].key));
        }
      })
      .catch(() => {
        // Error surfaced cleanly by main cinema fetch below
      });
    return () => {
      controller.abort();
    };
  }, [retryCount]);

  useEffect(() => {
    if (!id) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    // Use GPS/locality distance origin only when cinema belongs to active demo city
    const load = async () => {
      try {
        const found = await activeAdapter.getCinemaById(id, undefined, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!found) {
          setCinema(null);
          setShowtimes([]);
          setLoading(false);
          return;
        }

        const origin =
          found.cityId === selectedCity.id ? activeDistanceOrigin : undefined;
        const [resolvedCinema, entries] = await Promise.all([
          origin
            ? activeAdapter
                .getCinemaById(id, origin, { signal: controller.signal })
                .then((c) => c ?? found)
            : Promise.resolve(found),
          activeAdapter.getShowtimesForCinema({
            cinemaId: id,
            dateKey,
            origin,
            signal: controller.signal,
          }),
        ]);

        if (controller.signal.aborted) return;
        setCinema(resolvedCinema);
        setShowtimes(entries);
        setLoading(false);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load cinema showtimes.');
        setLoading(false);
      }
    };

    load();
    return () => {
      controller.abort();
    };
  }, [
    id,
    dateKey,
    selectedCity.id,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    retryCount,
  ]);

  const cinemaCity = useMemo(
    () => (cinema ? cities.find((c) => c.id === cinema.cityId) : undefined),
    [cinema, cities]
  );

  const groupedByMovie = useMemo(() => {
    const groups = new Map<string, { movie: CinemaShowtimeEntry['movie']; entries: CinemaShowtimeEntry[] }>();
    for (const entry of showtimes) {
      const existing = groups.get(entry.movie.id);
      if (existing) existing.entries.push(entry);
      else groups.set(entry.movie.id, { movie: entry.movie, entries: [entry] });
    }
    return [...groups.values()];
  }, [showtimes]);

  const lowestGlobalPrice = useMemo(() => {
    const totals = showtimes
      .map((s) => s.slot.finalPayableInr)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (totals.length === 0) return null;
    return Math.min(...totals);
  }, [showtimes]);

  if (!cinema && !loading) {
    return (
      <PageTransition>
        <div className="mx-auto max-w-4xl px-4 py-32 text-center">
          {error ? (
            <DataErrorState
              title="Could not load cinema details"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          ) : (
            <>
              <h1 className="font-display text-3xl text-[#F5F6FA]">Demo cinema not found</h1>
              <Link
                to="/cinemas"
                className="bg-gold-gradient mt-6 inline-flex rounded-full px-6 py-3 text-sm font-semibold text-[#080A12]"
              >
                Back to Cinemas
              </Link>
            </>
          )}
        </div>
      </PageTransition>
    );
  }

  const directionsUrl = cinema ? buildDirectionsUrl(cinema) : null;
  const cityName = cinemaCity?.name ?? '';

  return (
    <PageTransition>
      {cinema && (
        <>
          {/* Cinema Hero Header */}
          <section className="relative overflow-hidden border-b border-white/[0.07] bg-[#070B16] pb-12 pt-28 lg:pt-32">
            <div
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_60%_55%_at_75%_20%,rgba(212,175,95,0.12),transparent_65%)]"
              aria-hidden="true"
            />
            <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
              <Link
                to="/cinemas"
                className="inline-flex items-center gap-2 text-xs font-medium text-[#A4ADC2] transition hover:text-[#F0D59B]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Cinema Discovery
              </Link>

              <div className="mt-6 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
                <div className="max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#F0D59B]">
                      {(cinema.sourceMeta?.isDemo ?? cinema.isDemo)
                        ? 'DEMO DATA · Illustrative Venue'
                        : cinema.sourceMeta?.providerName ?? 'PROVIDER DATA'}
                    </span>
                    {!(cinema.sourceMeta?.isDemo ?? cinema.isDemo) && cinema.sourceMeta?.isStale && (
                      <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A]">
                        Stale data
                      </span>
                    )}
                    {cinema.isBrandVerified && cinema.brand && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-1 text-xs font-medium text-sky-200">
                        <BadgeCheck className="h-3.5 w-3.5" />
                        {cinema.brand}
                      </span>
                    )}
                    {cinema.screenCount !== null && (
                      <span className="rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs text-[#D2D8E6]">
                        {cinema.screenCount}{' '}
                        {(cinema.sourceMeta?.isDemo ?? cinema.isDemo) ? 'demo ' : ''}screens
                      </span>
                    )}
                  </div>

                  <h1 className="mt-4 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl">
                    {cinema.name}
                  </h1>

                  <p className="mt-3 inline-flex items-start gap-2 text-sm text-[#B8C0D4]">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
                    <span>
                      {formatDemoAddress(cinema, cityName)} · {cinema.area}, {cityName}
                    </span>
                  </p>

                  {Number.isFinite(cinema.distanceKm) && (
                    <p className="mt-1.5 text-xs text-[#8E98B2]">
                      Approx.{' '}
                      <span className="tabular-nums font-semibold text-[#F0D59B]">
                        {cinema.distanceKm.toFixed(1)} km
                      </span>
                      {cinema.distanceOriginLabel ? ` from ${cinema.distanceOriginLabel}` : ''}
                    </p>
                  )}

                  {cinema.formats.length > 0 && (
                    <div className="mt-5 flex flex-wrap gap-2">
                      {cinema.formats.map((fmt) => (
                        <span
                          key={fmt}
                          className="rounded-md border border-[#D4AF5F]/25 bg-[#D4AF5F]/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#F0D59B]"
                        >
                          {fmt}
                          {(cinema.sourceMeta?.isDemo ?? cinema.isDemo) ? ' (demo)' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {!(cinema.sourceMeta?.isDemo ?? cinema.isDemo) && (
                    <SourceAttribution sourceMeta={cinema.sourceMeta} className="mt-3" />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <a
                    href="#showtimes"
                    className="bg-gold-gradient inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold text-[#080A12] shadow-[0_12px_30px_-10px_rgba(212,175,95,0.6)]"
                  >
                    <Ticket className="h-4 w-4" />
                    Browse Showtimes
                  </a>
                  <button
                    type="button"
                    onClick={() => toggleCinema(cinema.id)}
                    aria-pressed={isCinemaSaved(cinema.id)}
                    title={
                      isCinemaSaved(cinema.id)
                        ? 'Saved on this device (click to remove)'
                        : 'Save on this device'
                    }
                    className={`glass-panel inline-flex items-center gap-2 rounded-full px-5 py-3 text-xs font-semibold transition ${
                      isCinemaSaved(cinema.id)
                        ? 'border-[#D4AF5F]/65 bg-[#D4AF5F]/18 text-[#F0D59B]'
                        : 'text-[#F5F6FA] hover:border-[#D4AF5F]/50'
                    }`}
                  >
                    <Bookmark
                      className={`h-3.5 w-3.5 ${isCinemaSaved(cinema.id) ? 'fill-[#D4AF5F] text-[#D4AF5F]' : 'text-[#D4AF5F]'}`}
                    />
                    {isCinemaSaved(cinema.id) ? 'Saved on Device' : 'Save Cinema'}
                  </button>
                  {directionsUrl && (
                    <a
                      href={directionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="glass-panel inline-flex items-center gap-2 rounded-full px-5 py-3 text-xs font-semibold text-[#F5F6FA] transition hover:border-[#D4AF5F]/50"
                    >
                      <span>Area Map (Approx.)</span>
                      <ExternalLink className="h-3.5 w-3.5 text-[#D4AF5F]" />
                    </a>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Showtimes Grouped by Movie & Date */}
          <section
            id="showtimes"
            className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16"
          >
            <div className="mb-8 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/22 bg-[#D4AF5F]/[0.05] px-4 py-3 text-xs leading-relaxed text-[#CFC6B0]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF5F]" />
              <span>
                All showtimes, screen labels, base prices, convenience fees, and 18% demo fee taxes
                below are <strong className="text-[#F0D59B]">illustrative demo data</strong>. No
                live seating, partner bookings, payments, or QR tickets are generated.
              </span>
            </div>

            {/* Date Selector */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-6">
              <div>
                <h2 className="font-display text-3xl font-semibold text-[#F5F6FA]">
                  Showtimes &amp; Price Breakdown
                </h2>
                <p className="mt-1 text-xs text-[#9AA4BC]">
                  Grouped by movie for your selected date · {cinema.baseFeeNote}
                </p>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                <Calendar className="h-4 w-4 shrink-0 text-[#D4AF5F]" />
                {dates.map((d) => {
                  const active = d.key === dateKey;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => setDateKey(d.key)}
                      className={`shrink-0 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
                        active
                          ? 'border-[#D4AF5F] bg-gold-gradient text-[#080A12]'
                          : 'border-white/10 bg-white/[0.03] text-[#C6CDE0] hover:border-white/25'
                      }`}
                    >
                      {d.dayLabel} · {d.dateNum} {d.monthLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Grouped Movie Showtimes */}
            <div className="mt-8 space-y-10">
              {loading ? (
                <div className="space-y-4">
                  {[0, 1, 2].map((i) => (
                    <SkeletonComparisonRow key={i} />
                  ))}
                </div>
              ) : error ? (
                <DataErrorState
                  title="Could not load cinema showtimes"
                  message={error}
                  onRetry={() => setRetryCount((n) => n + 1)}
                />
              ) : groupedByMovie.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/55 px-6 py-16 text-center">
                  <p className="font-display text-2xl text-[#F5F6FA]">
                    No demo showtimes scheduled for this date
                  </p>
                  <p className="mt-2 text-sm text-[#9AA4BC]">
                    Try another date above or return to Cinema Discovery.
                  </p>
                </div>
              ) : (
                groupedByMovie.map(({ movie, entries }) => {
                  const movieTotals = entries
                    .map((e) => e.slot.finalPayableInr)
                    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
                  const movieLowest = movieTotals.length > 0 ? Math.min(...movieTotals) : null;
                  return (
                    <div
                      key={movie.id}
                      className="rounded-3xl border border-white/[0.08] bg-[#090E1C]/80 p-5 sm:p-6"
                    >
                      <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-5 sm:flex-row sm:items-center">
                        <div className="flex items-center gap-4">
                          <div className="h-20 w-14 shrink-0 overflow-hidden rounded-xl ring-1 ring-white/10">
                            <MoviePoster movie={movie} compact />
                          </div>
                          <div>
                            <Link
                              to={`/movies/${movie.slug}`}
                              className="font-display text-2xl font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                            >
                              {movie.title}
                            </Link>
                            <p className="mt-1 text-xs text-[#9AA4BC]">
                              {movie.genres.join(' · ')} · {movie.languages.join(', ')}
                            </p>
                          </div>
                        </div>

                        <Link
                          to={`/movies/${movie.slug}#showtimes`}
                          className="self-start rounded-full border border-[#D4AF5F]/40 bg-[#D4AF5F]/10 px-4 py-2 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20 sm:self-auto"
                        >
                          Compare Across Cinemas
                        </Link>
                      </div>

                      <div className="mt-5 grid gap-4 lg:grid-cols-2">
                        {entries.map((entry) => (
                          <ShowtimeCard
                            key={entry.key}
                            entry={entry}
                            highlightLowest={
                              entry.slot.finalPayableInr !== null &&
                              movieLowest !== null &&
                              entry.slot.finalPayableInr === movieLowest &&
                              (entries.length > 1 ||
                                (lowestGlobalPrice !== null &&
                                  entry.slot.finalPayableInr === lowestGlobalPrice))
                            }
                          />
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </>
      )}
    </PageTransition>
  );
}
