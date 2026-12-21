import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Info,
  MapPin,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { MovieCard } from '../components/movie/MovieCard';
import { MoviePoster } from '../components/movie/MoviePoster';
import { SkeletonMovieCard } from '../components/ui/SkeletonCard';
import { DetectedLocationBanner } from '../components/ui/DetectedLocationBanner';
import { DataErrorState } from '../components/ui/DataErrorState';
import { useLocation } from '../context/LocationContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import type { Movie, MovieFilterState, MovieSortKey, ReleaseStatus } from '../types/cinecompare';
import {
  countActiveFilters,
  DEFAULT_MOVIE_FILTERS,
  filterAndSortMovies,
  getMovieSearchSuggestions,
  MOVIE_GENRES,
  MOVIE_LANGUAGES,
  MOVIE_SORT_OPTIONS,
} from '../utils/movieDiscovery';

const FORMATS = ['All', 'IMAX', 'Dolby Atmos', '4DX', 'Laser', 'Gold Class', '2D'];

export function MoviesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { selectedCity, displayLocationLabel, openLocationModal } = useLocation();

  const [movies, setMovies] = useState<Movie[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [searchFocused, setSearchFocused] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  // Read filters from URL search params so Homepage links & back/forward work seamlessly
  const filters = useMemo<MovieFilterState>(() => {
    const rawStatus = searchParams.get('status');
    const status: MovieFilterState['status'] =
      rawStatus === 'now_showing' || rawStatus === 'coming_soon' ? rawStatus : 'all';
    const rawSort = searchParams.get('sort') as MovieSortKey | null;
    const validSort = MOVIE_SORT_OPTIONS.some((o) => o.value === rawSort)
      ? (rawSort as MovieSortKey)
      : 'featured';

    return {
      query: searchParams.get('q') ?? '',
      language: searchParams.get('language') ?? 'All',
      genre: searchParams.get('genre') ?? 'All',
      status,
      format: searchParams.get('format') ?? 'All',
      sortBy: validSort,
    };
  }, [searchParams]);

  const updateFilter = (patch: Partial<MovieFilterState>) => {
    const next: MovieFilterState = { ...filters, ...patch };
    const params = new URLSearchParams();
    if (next.query.trim()) params.set('q', next.query);
    if (next.language !== 'All') params.set('language', next.language);
    if (next.genre !== 'All') params.set('genre', next.genre);
    if (next.status !== 'all') params.set('status', next.status);
    if (next.format !== 'All') params.set('format', next.format);
    if (next.sortBy !== 'featured') params.set('sort', next.sortBy);
    setSearchParams(params, { replace: true });
  };

  const clearAllFilters = () => {
    setSearchParams(new URLSearchParams(), { replace: true });
    setHighlightedIdx(-1);
  };

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    activeAdapter
      .getMovies({ cityId: selectedCity.id, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setMovies(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load demo movie catalog.');
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [selectedCity.id, retryCount]);

  // Close suggestions dropdown on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const filteredMovies = useMemo(
    () => filterAndSortMovies(movies, filters, selectedCity.id),
    [movies, filters, selectedCity.id]
  );

  const suggestions = useMemo(
    () => (filters.query.trim() ? getMovieSearchSuggestions(movies, filters.query, 6) : []),
    [movies, filters.query]
  );

  const activeFilterCount = countActiveFilters(filters);

  const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setSearchFocused(false);
      return;
    }
    if (suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && highlightedIdx >= 0 && suggestions[highlightedIdx]) {
      e.preventDefault();
      setSearchFocused(false);
      navigate(`/movies/${suggestions[highlightedIdx].slug}`);
    }
  };

  const statusTabs: Array<{ value: 'all' | ReleaseStatus; label: string }> = [
    { value: 'all', label: 'All Releases' },
    { value: 'now_showing', label: `Now Showing in ${selectedCity.name}` },
    { value: 'coming_soon', label: 'Coming Soon' },
  ];

  return (
    <PageTransition>
      <div className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        <DetectedLocationBanner className="mb-6" />

        {/* Page Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-7 md:flex-row md:items-end">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
              Movie Discovery · Demo Data
            </p>
            <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl">
              Explore Movies
            </h1>
            <p className="mt-2 max-w-xl text-sm text-[#9AA4BC]">
              Search and combine language, genre, release status, format, and rating filters across
              our illustrative demo catalog.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={openLocationModal}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-[#E2E7F2] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
            >
              <MapPin className="h-3.5 w-3.5 text-[#D4AF5F]" />
              {displayLocationLabel}
            </button>
            <p className="text-xs text-[#8E98B2]">
              <span className="tabular-nums font-semibold text-[#F0D59B]">
                {filteredMovies.length}
              </span>{' '}
              demo {filteredMovies.length === 1 ? 'film' : 'films'}
            </p>
          </div>
        </div>

        {/* Demo honesty strip */}
        <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-[#D4AF5F]/20 bg-[#D4AF5F]/[0.05] px-4 py-2.5 text-xs text-[#CFC6B0]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
          <span>
            <strong className="text-[#F0D59B]">DEMO DATA:</strong> All titles, ratings, release
            dates, cast names, and city availability tags are fictional samples structured for
            future movie catalog APIs.
          </span>
        </div>

        {/* Search & Combined Filter Panel */}
        <div className="mt-6 space-y-5 rounded-3xl border border-white/[0.08] bg-[#0B1020]/75 p-4 sm:p-6">
          {/* Top row: Search Bar + Sort + Release Status */}
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
            <div ref={searchContainerRef} className="relative flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D4AF5F]" />
              <input
                type="text"
                value={filters.query}
                onFocus={() => setSearchFocused(true)}
                onKeyDown={handleSearchKeyDown}
                onChange={(e) => {
                  updateFilter({ query: e.target.value });
                  setSearchFocused(true);
                  setHighlightedIdx(-1);
                }}
                placeholder="Search movie title, genre, language, or demo cast..."
                aria-label="Search movies"
                role="combobox"
                aria-expanded={searchFocused && filters.query.trim().length > 0}
                aria-controls="movie-search-suggestions"
                className="w-full rounded-2xl border border-white/12 bg-white/[0.045] py-3 pl-11 pr-10 text-sm text-[#F5F6FA] placeholder-[#7C86A0] transition focus:border-[#D4AF5F]/65 focus:bg-white/[0.07] focus:outline-none"
              />
              {filters.query && (
                <button
                  type="button"
                  onClick={() => {
                    updateFilter({ query: '' });
                    setHighlightedIdx(-1);
                  }}
                  aria-label="Clear movie search"
                  className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/[0.08] text-[#C6CDE0] transition hover:bg-white/[0.16] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Search Suggestions Dropdown */}
              <AnimatePresence>
                {searchFocused && filters.query.trim().length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16 }}
                    id="movie-search-suggestions"
                    role="listbox"
                    className="absolute inset-x-0 top-[calc(100%+6px)] z-30 max-h-72 overflow-y-auto rounded-2xl border border-white/12 bg-[#0D1325]/98 p-1.5 shadow-[0_24px_65px_rgba(0,0,0,0.88)] backdrop-blur-xl"
                  >
                    {suggestions.length === 0 ? (
                      <div className="px-4 py-4 text-center text-xs text-[#9AA4BC]">
                        No demo movies match &ldquo;{filters.query.trim()}&rdquo;.
                      </div>
                    ) : (
                      suggestions.map((m, idx) => (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          aria-selected={idx === highlightedIdx}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          onClick={() => {
                            setSearchFocused(false);
                            navigate(`/movies/${m.slug}`);
                          }}
                          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
                            idx === highlightedIdx ? 'bg-[#D4AF5F]/18' : 'hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="h-12 w-8 shrink-0 overflow-hidden rounded-md ring-1 ring-white/10">
                            <MoviePoster movie={m} compact />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-[#F5F6FA]">
                              {m.title}
                            </p>
                            <p className="truncate text-[11px] text-[#8E98B2]">
                              {m.genres.join(' · ')} · {m.primaryLanguage} ·{' '}
                              {m.releaseStatus === 'coming_soon' ? 'Coming Soon' : 'Now Showing'}
                            </p>
                          </div>
                          {m.rating !== null && (
                            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[#F0D59B]">
                              <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
                              {m.rating.toFixed(1)}
                            </span>
                          )}
                        </button>
                      ))
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex items-center gap-2 text-xs text-[#9AA4BC]">
                Format
                <select
                  value={filters.format}
                  onChange={(e) => updateFilter({ format: e.target.value })}
                  className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
                >
                  {FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-[#9AA4BC]">
                Sort
                <select
                  value={filters.sortBy}
                  onChange={(e) => updateFilter({ sortBy: e.target.value as MovieSortKey })}
                  className="rounded-xl border border-white/12 bg-[#0F1528] px-3 py-2.5 text-xs font-medium text-[#F5F6FA] focus:border-[#D4AF5F]/60 focus:outline-none"
                >
                  {MOVIE_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Release Status Pills */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {statusTabs.map((tab) => {
                const active = filters.status === tab.value;
                return (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => updateFilter({ status: tab.value })}
                    className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'border-[#D4AF5F] bg-gold-gradient text-[#080A12]'
                        : 'border-white/10 bg-white/[0.03] text-[#B4BED4] hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-[#F0D59B] transition hover:border-[#D4AF5F]/55 hover:bg-[#D4AF5F]/12"
              >
                <RotateCcw className="h-3 w-3" />
                Clear all filters ({activeFilterCount})
              </button>
            )}
          </div>

          {/* Language Pills */}
          <div className="space-y-2.5">
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8E98B2]">
              <SlidersHorizontal className="h-3 w-3 text-[#D4AF5F]" />
              Language
            </p>
            <div className="flex flex-wrap gap-2">
              {['All', ...MOVIE_LANGUAGES].map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => updateFilter({ language: lang })}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filters.language === lang
                      ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/18 text-[#F0D59B]'
                      : 'border-white/10 bg-white/[0.025] text-[#A4ADC2] hover:border-white/25 hover:text-white'
                  }`}
                >
                  {lang}
                </button>
              ))}
            </div>
          </div>

          {/* Genre Pills */}
          <div className="space-y-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8E98B2]">
              Genre
            </p>
            <div className="flex flex-wrap gap-2">
              {['All', ...MOVIE_GENRES].map((genre) => (
                <button
                  key={genre}
                  type="button"
                  onClick={() => updateFilter({ genre })}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filters.genre === genre
                      ? 'border-[#D4AF5F]/70 bg-[#D4AF5F]/18 text-[#F0D59B]'
                      : 'border-white/10 bg-white/[0.025] text-[#A4ADC2] hover:border-white/25 hover:text-white'
                  }`}
                >
                  {genre}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Results Grid */}
        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {loading ? (
            [0, 1, 2, 3, 4, 5, 6, 7].map((i) => <SkeletonMovieCard key={i} />)
          ) : error ? (
            <div className="col-span-full">
              <DataErrorState
                title="Could not load movie catalog"
                message={error}
                onRetry={() => setRetryCount((n) => n + 1)}
              />
            </div>
          ) : filteredMovies.length === 0 ? (
            <div className="col-span-full rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/55 px-6 py-20 text-center">
              <p className="font-display text-2xl font-semibold text-[#F5F6FA]">
                No matching demo movies found
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-[#9AA4BC]">
                Your current search or filter combination returned zero results
                {filters.status === 'now_showing' ? ` for ${selectedCity.name}` : ''}. Try broadening
                your filters or switching demo cities.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="bg-gold-gradient rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12]"
                >
                  Clear all filters
                </button>
                {filters.status === 'now_showing' && (
                  <button
                    type="button"
                    onClick={openLocationModal}
                    className="rounded-full border border-white/15 bg-white/[0.04] px-5 py-2.5 text-xs font-semibold text-[#F5F6FA] hover:border-[#D4AF5F]/45"
                  >
                    Change Demo City
                  </button>
                )}
              </div>
            </div>
          ) : (
            filteredMovies.map((movie, idx) => (
              <MovieCard key={movie.id} movie={movie} index={idx} />
            ))
          )}
        </div>
      </div>
    </PageTransition>
  );
}

export { DEFAULT_MOVIE_FILTERS };
