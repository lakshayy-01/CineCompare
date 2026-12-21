import { useEffect, useMemo, useState } from 'react';
import { Info, MapPin, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { CinemaCard } from '../components/cinema/CinemaCard';
import { SkeletonComparisonRow } from '../components/ui/SkeletonCard';
import { DetectedLocationBanner } from '../components/ui/DetectedLocationBanner';
import { DataErrorState } from '../components/ui/DataErrorState';
import { useLocation } from '../context/LocationContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import type {
  Cinema,
  CinemaFilterState,
  CinemaShowtimeEntry,
  CinemaSortKey,
  DateOption,
  Movie,
  ShowtimePeriod,
} from '../types/cinecompare';
import {
  buildCinemaDiscoveryItems,
  countActiveCinemaFilters,
  createDefaultCinemaFilters,
  DISTANCE_OPTIONS,
  SHOWTIME_PERIODS,
} from '../utils/cinemaDiscovery';
import { getNowShowingInCity, MOVIE_LANGUAGES } from '../utils/movieDiscovery';

export function CinemasPage() {
  const {
    selectedCity,
    selectedLocality,
    displayLocationLabel,
    activeDistanceOrigin,
    openLocationModal,
  } = useLocation();

  const [cinemas, setCinemas] = useState<Cinema[]>([]);
  const [movies, setMovies] = useState<Movie[]>([]);
  const [dates, setDates] = useState<DateOption[]>([]);
  const [showtimesByCinema, setShowtimesByCinema] = useState<
    Record<string, CinemaShowtimeEntry[]>
  >({});
  const [filters, setFilters] = useState<CinemaFilterState>(() => createDefaultCinemaFilters());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      activeAdapter.getMovies({ cityId: selectedCity.id, signal: controller.signal }),
      activeAdapter.getDates({ signal: controller.signal }),
    ])
      .then(([m, d]) => {
        if (controller.signal.aborted) return;
        setMovies(m);
        setDates(d);
        if (d.length > 0) {
          setFilters((prev) =>
            d.some((opt) => opt.key === prev.dateKey) ? prev : { ...prev, dateKey: d[0].key }
          );
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load cinema metadata.');
      });
    return () => {
      controller.abort();
    };
  }, [selectedCity.id, retryCount]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(async () => {
      try {
        const [cityCinemas, cityShowtimes] = await Promise.all([
          activeAdapter.getCinemasByCity({
            cityId: selectedCity.id,
            locality: selectedLocality,
            coordinates: activeDistanceOrigin.coordinates,
            originLabel: activeDistanceOrigin.originLabel,
            signal: controller.signal,
          }),
          activeAdapter.getShowtimesByCity({
            cityId: selectedCity.id,
            dateKey: filters.dateKey,
            locality: selectedLocality,
            coordinates: activeDistanceOrigin.coordinates,
            originLabel: activeDistanceOrigin.originLabel,
            signal: controller.signal,
          }),
        ]);
        if (controller.signal.aborted) return;
        setCinemas(cityCinemas);
        setShowtimesByCinema(cityShowtimes);
        setLoading(false);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load demo cinemas.');
        setLoading(false);
      }
    }, 150);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    selectedCity.id,
    selectedLocality,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    filters.dateKey,
    retryCount,
  ]);

  const cityMovies = useMemo(
    () => getNowShowingInCity(movies, selectedCity.id),
    [movies, selectedCity.id]
  );

  // Reset movie filter if switching cities makes it unavailable in the new city
  useEffect(() => {
    if (
      filters.movieId !== 'all' &&
      cityMovies.length > 0 &&
      !cityMovies.some((m) => m.id === filters.movieId)
    ) {
      setFilters((prev) => ({ ...prev, movieId: 'all' }));
    }
  }, [cityMovies, filters.movieId]);

  const discoveryItems = useMemo(
    () =>
      buildCinemaDiscoveryItems({
        cinemas,
        cityName: selectedCity.name,
        cityId: selectedCity.id,
        movies,
        showtimesByCinema,
        filters,
      }),
    [cinemas, selectedCity.name, selectedCity.id, movies, showtimesByCinema, filters]
  );

  const activeFilterCount = countActiveCinemaFilters(filters);

  const updateFilter = (patch: Partial<CinemaFilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const clearAllFilters = () => {
    setFilters(createDefaultCinemaFilters(dates[0]?.key));
  };

  return (
    <PageTransition>
      <div className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        <DetectedLocationBanner className="mb-6" />

        {/* Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-7 sm:flex-row sm:items-end">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
              Cinema Discovery · DEMO DATA
            </p>
            <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl">
              Cinemas in {displayLocationLabel}
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#9AA4BC]">
              Browse fictional demo venues sorted from{' '}
              <strong className="text-[#E2E7F2]">{activeDistanceOrigin.originLabel}</strong>,
              filter by movie, language, date, showtime window, or distance, and compare total
              demo prices transparently.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={openLocationModal}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF5F]/45 bg-[#D4AF5F]/10 px-4 py-2 text-xs font-semibold text-[#F0D59B] transition hover:bg-[#D4AF5F]/20"
            >
              <MapPin className="h-3.5 w-3.5" />
              Change Location
            </button>
            <p className="text-xs text-[#8E98B2]">
              <span className="tabular-nums font-semibold text-[#F0D59B]">
                {discoveryItems.length}
              </span>{' '}
              demo {discoveryItems.length === 1 ? 'cinema' : 'cinemas'}
            </p>
          </div>
        </div>

        {/* Honesty Strip */}
        <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/20 bg-[#D4AF5F]/[0.05] px-4 py-2.5 text-xs text-[#CFC6B0]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
          <span>
            <strong className="text-[#F0D59B]">DEMO DATA:</strong> Cinema names, addresses,
            showtimes, convenience fees, and taxes are illustrative samples. No live cinema
            partnerships, real seat counts, or bookings are active.
          </span>
        </div>

        {/* Search & Combined Filter Bar */}
        <div className="mt-6 space-y-5 rounded-3xl border border-white/[0.08] bg-[#0B1020]/75 p-4 sm:p-6">
          {/* Search + Sort */}
          <div className="flex flex-col gap-3.5 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D4AF5F]" />
              <input
                type="text"
                value={filters.query}
                onChange={(e) => updateFilter({ query: e.target.value })}
                placeholder="Search cinema name, city, or locality..."
                aria-label="Search cinemas"
                className="w-full rounded-2xl border border-white/12 bg-white/[0.045] py-3 pl-11 pr-10 text-sm text-[#F5F6FA] placeholder-[#7C86A0] transition focus:border-[#D4AF5F]/65 focus:bg-white/[0.07] focus:outline-none"
              />
              {filters.query && (
                <button
                  type="button"
                  onClick={() => updateFilter({ query: '' })}
                  aria-label="Clear cinema search"
                  className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/[0.08] text-[#C6CDE0] transition hover:bg-white/[0.16] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex items-center gap-2 text-xs text-[#9AA4BC]">
                Sort
                <select
                  value={filters.sortBy}
                  onChange={(e) => updateFilter({ sortBy: e.target.value as CinemaSortKey })}
                  className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
                >
                  <option value="distance_asc">Nearest Distance</option>
                  <option value="name_asc">Cinema Name (A–Z)</option>
                </select>
              </label>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-[#F0D59B] transition hover:border-[#D4AF5F]/55 hover:bg-[#D4AF5F]/12"
                >
                  <RotateCcw className="h-3 w-3" />
                  Clear All ({activeFilterCount})
                </button>
              )}
            </div>
          </div>

          {/* Combined Dropdown Filters: Movie, Language, Showtime Period, Distance */}
          <div className="grid gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#9AA4BC]">
              <span className="inline-flex items-center gap-1.5 uppercase tracking-[0.12em]">
                <SlidersHorizontal className="h-3 w-3 text-[#D4AF5F]" />
                Movie
              </span>
              <select
                value={filters.movieId}
                onChange={(e) => updateFilter({ movieId: e.target.value })}
                className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
              >
                <option value="all">All Movies ({cityMovies.length})</option>
                {cityMovies.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#9AA4BC]">
              <span className="uppercase tracking-[0.12em]">Language</span>
              <select
                value={filters.language}
                onChange={(e) => updateFilter({ language: e.target.value })}
                className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
              >
                <option value="All">All Languages</option>
                {MOVIE_LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#9AA4BC]">
              <span className="uppercase tracking-[0.12em]">Showtime Window</span>
              <select
                value={filters.period}
                onChange={(e) =>
                  updateFilter({ period: e.target.value as 'all' | ShowtimePeriod })
                }
                className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
              >
                {SHOWTIME_PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[#9AA4BC]">
              <span className="uppercase tracking-[0.12em]">Distance</span>
              <select
                value={filters.maxDistanceKm === null ? 'all' : String(filters.maxDistanceKm)}
                onChange={(e) =>
                  updateFilter({
                    maxDistanceKm: e.target.value === 'all' ? null : Number(e.target.value),
                  })
                }
                className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
              >
                {DISTANCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Date Selector Strip */}
          <div className="flex items-center gap-2 overflow-x-auto border-t border-white/[0.06] pt-4">
            <span className="shrink-0 pr-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#8E98B2]">
              Date:
            </span>
            {dates.map((d) => {
              const active = filters.dateKey === d.key;
              return (
                <button
                  key={d.key}
                  type="button"
                  onClick={() => updateFilter({ dateKey: d.key })}
                  className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'border-[#D4AF5F] bg-gold-gradient text-[#080A12]'
                      : 'border-white/10 bg-white/[0.03] text-[#B4BED4] hover:border-white/25 hover:text-white'
                  }`}
                >
                  {d.dayLabel} · {d.dateNum} {d.monthLabel}
                </button>
              );
            })}
          </div>
        </div>

        {/* Results */}
        <div className="mt-8">
          {loading ? (
            <div className="space-y-4">
              {[0, 1, 2].map((i) => (
                <SkeletonComparisonRow key={i} />
              ))}
            </div>
          ) : error ? (
            <DataErrorState
              title="Could not load cinema listings"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          ) : discoveryItems.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/55 px-6 py-20 text-center">
              <p className="font-display text-2xl font-semibold text-[#F5F6FA]">
                No matching demo cinemas found
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-[#9AA4BC]">
                No illustrative venues in {selectedCity.name} matched your active search or
                combined filters.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="bg-gold-gradient rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12]"
                >
                  Clear All Filters
                </button>
                <button
                  type="button"
                  onClick={openLocationModal}
                  className="rounded-full border border-white/15 bg-white/[0.04] px-5 py-2.5 text-xs font-semibold text-[#F5F6FA] hover:border-[#D4AF5F]/45"
                >
                  Switch Demo City
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {discoveryItems.map((item, idx) => (
                <CinemaCard key={item.cinema.id} item={item} index={idx} />
              ))}
            </div>
          )}
        </div>
      </div>
    </PageTransition>
  );
}
