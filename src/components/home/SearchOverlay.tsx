import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Film, MapPin, Search, Star, X } from 'lucide-react';
import { useCompare } from '../../context/CompareContext';
import { useLocation } from '../../context/LocationContext';
import { activeAdapter } from '../../services/adapterFactory';
import { isAbortError } from '../../services/cinemaAdapter';
import type { Cinema, Movie } from '../../types/cinecompare';
import { formatDistanceKm, formatInr } from '../../utils/format';
import { MoviePoster } from '../movie/MoviePoster';

const QUICK_TAGS = ['IMAX', 'Hindi', 'Tamil', 'Sci-Fi', 'Dolby Atmos', 'Drama'];

export function SearchOverlay() {
  const { isSearchOpen, closeSearch, openSearch } = useCompare();
  const {
    selectedCity,
    selectedLocality,
    displayLocationLabel,
    activeDistanceOrigin,
    openLocationModal,
  } = useLocation();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<{ movies: Movie[]; cinemas: Cinema[] }>({
    movies: [],
    cinemas: [],
  });

  // Global Cmd/Ctrl + K shortcut
  useEffect(() => {
    const handleShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (isSearchOpen) closeSearch();
        else openSearch();
      } else if (e.key === 'Escape' && isSearchOpen) {
        closeSearch();
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [isSearchOpen, openSearch, closeSearch]);

  useEffect(() => {
    if (isSearchOpen) {
      const t = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
    setQuery('');
  }, [isSearchOpen]);

  useEffect(() => {
    if (!isSearchOpen) return;
    const controller = new AbortController();
    setLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(async () => {
      try {
        const res = await activeAdapter.search(query, selectedCity.id, {
          locality: selectedLocality,
          coordinates: activeDistanceOrigin.coordinates,
          originLabel: activeDistanceOrigin.originLabel,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResults(res);
        setLoading(false);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setSearchError(err instanceof Error ? err.message : 'Search request failed.');
        setLoading(false);
      }
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    query,
    selectedCity.id,
    selectedLocality,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    isSearchOpen,
  ]);

  const go = (path: string) => {
    closeSearch();
    navigate(path);
  };

  return (
    <AnimatePresence>
      {isSearchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[10vh]"
          role="dialog"
          aria-modal="true"
          aria-label="Search movies and demo cinemas"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={closeSearch}
            className="absolute inset-0 bg-black/78 backdrop-blur-md"
          />

          <motion.div
            initial={{ opacity: 0, y: -18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.97 }}
            transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 w-full max-w-2xl overflow-hidden rounded-3xl border border-white/12 bg-[#0A0F1F]/95 shadow-[0_32px_100px_-16px_rgba(0,0,0,0.92)] backdrop-blur-2xl"
          >
            {/* Input Row */}
            <div className="flex items-center gap-3 border-b border-white/[0.08] px-5 py-4">
              <Search className="h-5 w-5 shrink-0 text-[#D4AF5F]" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search movies, genres, formats, or ${selectedCity.name} demo venues...`}
                aria-label="Search movies and demo cinemas"
                className="w-full bg-transparent text-base text-[#F5F6FA] placeholder-[#6C768E] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="text-xs text-[#8E98B2] transition hover:text-white"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={closeSearch}
                aria-label="Close search"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 text-[#A4ADC2] transition hover:border-[#D4AF5F]/50 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Quick filter chips */}
            <div className="flex items-center gap-2 overflow-x-auto border-b border-white/[0.06] px-5 py-3">
              <span className="shrink-0 text-[10.5px] font-medium uppercase tracking-[0.16em] text-[#6C768E]">
                Quick:
              </span>
              {QUICK_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setQuery(tag)}
                  className="shrink-0 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-xs text-[#A4ADC2] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
                >
                  {tag}
                </button>
              ))}
            </div>

            {/* Results */}
            <div className="max-h-[60vh] overflow-y-auto p-4 sm:p-5">
              {loading ? (
                <div className="space-y-3 py-1">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex items-center gap-3 rounded-2xl p-2">
                      <div className="h-14 w-10 rounded-lg skeleton-shimmer" />
                      <div className="flex-1 space-y-2">
                        <div className="h-4 w-1/2 rounded skeleton-shimmer" />
                        <div className="h-3 w-1/3 rounded skeleton-shimmer" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : searchError ? (
                <div role="alert" className="rounded-2xl border border-red-400/25 bg-red-500/[0.06] px-4 py-6 text-center text-xs text-red-200">
                  {searchError}
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Movies */}
                  <div>
                    <p className="mb-2.5 flex items-center gap-2 px-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8E98B2]">
                      <Film className="h-3.5 w-3.5 text-[#D4AF5F]" />
                      {query ? 'Matching Movies' : 'Popular Picks (Demo)'}
                    </p>
                    {results.movies.length === 0 ? (
                      <p className="px-2 py-3 text-sm text-[#6C768E]">
                        No movies matched &ldquo;{query}&rdquo;.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {results.movies.map((movie) => (
                          <button
                            key={movie.id}
                            type="button"
                            onClick={() => go(`/movies/${movie.slug}`)}
                            className="group flex w-full items-center gap-3.5 rounded-2xl p-2 text-left transition hover:bg-white/[0.05]"
                          >
                            <div className="h-16 w-11 shrink-0 overflow-hidden rounded-lg ring-1 ring-white/10">
                              <MoviePoster movie={movie} compact />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-semibold text-[#F5F6FA] group-hover:text-[#F0D59B]">
                                {movie.title}
                              </p>
                              <p className="mt-0.5 truncate text-xs text-[#8E98B2]">
                                {movie.genres.join(' · ')} · {movie.primaryLanguage}
                              </p>
                              <div className="mt-1 flex items-center gap-3 text-[11px] text-[#A4ADC2]">
                                {movie.rating !== null && (
                                  <span className="inline-flex items-center gap-1 text-[#F0D59B]">
                                    <Star className="h-3 w-3 fill-[#D4AF5F] text-[#D4AF5F]" />
                                    {movie.rating.toFixed(1)}
                                  </span>
                                )}
                                {movie.releaseStatus === 'coming_soon' ? (
                                  <span className="text-sky-200">
                                    Coming {movie.releaseDateLabel}
                                  </span>
                                ) : movie.startingPriceInr !== null ? (
                                  <span className="tabular-nums">
                                    From {formatInr(movie.startingPriceInr)} demo
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            <ArrowUpRight className="h-4 w-4 shrink-0 text-[#6C768E] transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#D4AF5F]" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Cinemas */}
                  <div>
                    <div className="mb-2.5 flex items-center justify-between px-2">
                      <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8E98B2]">
                        <MapPin className="h-3.5 w-3.5 text-[#D4AF5F]" />
                        Demo Venues in {displayLocationLabel}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          closeSearch();
                          openLocationModal();
                        }}
                        className="text-[11px] font-medium text-[#F0D59B] transition hover:underline"
                      >
                        Change location
                      </button>
                    </div>
                    {results.cinemas.length === 0 ? (
                      <p className="px-2 py-2 text-sm text-[#6C768E]">
                        No demo venues matched &ldquo;{query}&rdquo; in {selectedCity.name}.
                      </p>
                    ) : (
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {results.cinemas.map((cinema) => (
                          <button
                            key={cinema.id}
                            type="button"
                            onClick={() => go(`/cinemas/${cinema.id}`)}
                            className="group flex flex-col items-start rounded-2xl border border-white/[0.06] bg-white/[0.02] p-3 text-left transition hover:border-[#D4AF5F]/35 hover:bg-white/[0.05]"
                          >
                            <span className="flex w-full items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-[#F5F6FA] group-hover:text-[#F0D59B]">
                                {cinema.name}
                              </span>
                              {cinema.isInSelectedLocality && (
                                <span className="shrink-0 rounded-full bg-[#D4AF5F]/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-[#F0D59B]">
                                  In area
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 text-xs text-[#8E98B2]">
                              {cinema.area}
                              {formatDistanceKm(cinema.distanceKm)
                                ? ` · ${formatDistanceKm(cinema.distanceKm)}`
                                : ''}{' '}
                              ·{' '}
                              {cinema.startingTotalInr !== null ? (
                                <>
                                  Demo total from{' '}
                                  <span className="tabular-nums text-[#F0D59B]">
                                    {formatInr(cinema.startingTotalInr)}
                                  </span>
                                </>
                              ) : (
                                <span>Price unavailable</span>
                              )}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-white/[0.06] bg-white/[0.015] px-5 py-2.5 text-[11px] text-[#6C768E]">
              <span>Illustrative demo search index</span>
              <span className="hidden sm:inline">Press Esc to close · ⌘K to toggle</span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
