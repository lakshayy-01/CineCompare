import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  Film,
  HardDrive,
  MapPin,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import { PageTransition } from '../components/layout/PageTransition';
import { MovieCard } from '../components/movie/MovieCard';
import { DataErrorState } from '../components/ui/DataErrorState';
import { SkeletonMovieCard } from '../components/ui/SkeletonCard';
import { useLocation } from '../context/LocationContext';
import { useWatchlist } from '../context/WatchlistContext';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import type { Cinema, Movie } from '../types/cinecompare';
import { formatDemoAddress } from '../utils/cinemaDiscovery';
import { formatDistanceKm, formatInr } from '../utils/format';
import { resolveSavedItems } from '../utils/watchlist';

export function SavedPage() {
  const { cities, selectedCity, activeDistanceOrigin } = useLocation();
  const {
    savedMovieSlugs,
    savedCinemaIds,
    totalSavedCount,
    droppedPersistedCount,
    clearDroppedNotice,
    removeCinema,
    clearMovies,
    clearCinemas,
    clearAll,
    pruneMissingIds,
  } = useWatchlist();

  const [movies, setMovies] = useState<Movie[]>([]);
  const [cinemasById, setCinemasById] = useState<Map<string, Cinema>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const load = async () => {
      try {
        const [allMovies, cinemaResults] = await Promise.all([
          activeAdapter.getMovies({ cityId: selectedCity.id, signal: controller.signal }),
          Promise.all(
            savedCinemaIds.map((id) =>
              activeAdapter.getCinemaById(id, undefined, { signal: controller.signal }).then((c) => {
                if (!c) return undefined;
                if (c.cityId === selectedCity.id) {
                  return activeAdapter.getCinemaById(id, activeDistanceOrigin, {
                    signal: controller.signal,
                  });
                }
                return c;
              })
            )
          ),
        ]);
        if (controller.signal.aborted) return;
        setMovies(allMovies);
        const map = new Map<string, Cinema>();
        for (const c of cinemaResults) {
          if (c) map.set(c.id, c);
        }
        setCinemasById(map);
        setLoading(false);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : 'Unable to load saved demo items.');
        setLoading(false);
      }
    };

    load();
    return () => {
      controller.abort();
    };
  }, [
    savedCinemaIds,
    selectedCity.id,
    activeDistanceOrigin.coordinates,
    activeDistanceOrigin.originLabel,
    retryCount,
  ]);

  const resolvedMovies = useMemo(() => {
    const bySlug = new Map(movies.map((m) => [m.slug, m]));
    return resolveSavedItems(savedMovieSlugs, (slug) => bySlug.get(slug));
  }, [movies, savedMovieSlugs]);

  const resolvedCinemas = useMemo(
    () => resolveSavedItems(savedCinemaIds, (id) => cinemasById.get(id)),
    [savedCinemaIds, cinemasById]
  );

  const totalMissing = resolvedMovies.missingIds.length + resolvedCinemas.missingIds.length;

  return (
    <PageTransition>
      <div className="mx-auto max-w-7xl px-4 pb-20 pt-28 sm:px-6 lg:px-8 lg:pt-32">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/[0.07] pb-8 sm:flex-row sm:items-end">
          <div>
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D4AF5F]">
              <HardDrive className="h-3.5 w-3.5" />
              Saved on this device
            </p>
            <h1 className="mt-2 font-display text-4xl font-semibold tracking-tight text-[#F5F6FA] sm:text-5xl">
              Your Saved Watchlist
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#9AA4BC]">
              Quick access to demo movies and cinemas you bookmarked locally in this browser. No
              login, account, or cloud sync is used.
            </p>
          </div>

          {totalSavedCount > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className="inline-flex items-center gap-1.5 self-start rounded-full border border-white/12 bg-white/[0.04] px-4 py-2 text-xs font-medium text-[#C6CDE0] transition hover:border-red-400/40 hover:text-red-300 sm:self-auto"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear all ({totalSavedCount})
            </button>
          )}
        </div>

        {/* Notices */}
        <div className="mt-5 space-y-3">
          {droppedPersistedCount > 0 && (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.07] px-4 py-3 text-xs text-[#F5E6C3]">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                <span>
                  {droppedPersistedCount} corrupt or invalid saved{' '}
                  {droppedPersistedCount === 1 ? 'entry was' : 'entries were'} safely ignored when
                  reading local storage.
                </span>
              </div>
              <button
                type="button"
                onClick={clearDroppedNotice}
                aria-label="Dismiss storage notice"
                className="rounded-full p-1 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {!loading && !error && totalMissing > 0 && (
            <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/[0.07] px-4 py-3 text-xs text-[#F5E6C3] sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                <span>
                  {totalMissing} saved {totalMissing === 1 ? 'item is' : 'items are'} no longer
                  available or outdated in the current demo dataset (
                  {[...resolvedMovies.missingIds, ...resolvedCinemas.missingIds].join(', ')}).
                </span>
              </div>
              <button
                type="button"
                onClick={() => pruneMissingIds(resolvedMovies.missingIds, resolvedCinemas.missingIds)}
                className="shrink-0 self-start rounded-full border border-amber-300/40 bg-amber-300/12 px-3.5 py-1.5 text-[11px] font-semibold text-[#FDE68A] transition hover:bg-amber-300/20 sm:self-auto"
              >
                Remove unavailable
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            <SkeletonMovieCard />
            <SkeletonMovieCard />
            <SkeletonMovieCard />
            <SkeletonMovieCard />
          </div>
        ) : error ? (
          <div className="mt-10">
            <DataErrorState
              title="Could not load saved items"
              message={error}
              onRetry={() => setRetryCount((n) => n + 1)}
            />
          </div>
        ) : (
          <div className="mt-10 space-y-16">
            {/* Section 1: Saved Movies */}
            <section aria-labelledby="saved-movies-heading">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 text-[#F0D59B]">
                    <Film className="h-4 w-4" />
                  </span>
                  <div>
                    <h2
                      id="saved-movies-heading"
                      className="font-display text-2xl font-semibold text-[#F5F6FA] sm:text-3xl"
                    >
                      Saved Movies ({resolvedMovies.items.length})
                    </h2>
                    <p className="text-xs text-[#8E98B2]">Stored locally · DEMO DATA</p>
                  </div>
                </div>
                {resolvedMovies.items.length > 0 && (
                  <button
                    type="button"
                    onClick={clearMovies}
                    className="text-xs font-medium text-[#9AA4BC] transition hover:text-red-300"
                  >
                    Clear movies
                  </button>
                )}
              </div>

              {resolvedMovies.items.length === 0 ? (
                <div className="mt-6 flex flex-col items-center rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/50 px-6 py-14 text-center">
                  <Bookmark className="h-7 w-7 text-[#D4AF5F]/75" />
                  <p className="mt-4 font-display text-xl font-semibold text-[#F5F6FA]">
                    No saved movies yet
                  </p>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9AA4BC]">
                    Tap the bookmark button on any movie card or detail page to keep it saved on
                    this device.
                  </p>
                  <Link
                    to="/movies"
                    className="bg-gold-gradient mt-5 inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12]"
                  >
                    Explore Movies
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              ) : (
                <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
                  {resolvedMovies.items.map((movie, idx) => (
                    <MovieCard key={movie.id} movie={movie} index={idx} />
                  ))}
                </div>
              )}
            </section>

            {/* Section 2: Saved Cinemas */}
            <section aria-labelledby="saved-cinemas-heading">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#D4AF5F]/35 bg-[#D4AF5F]/12 text-[#F0D59B]">
                    <MapPin className="h-4 w-4" />
                  </span>
                  <div>
                    <h2
                      id="saved-cinemas-heading"
                      className="font-display text-2xl font-semibold text-[#F5F6FA] sm:text-3xl"
                    >
                      Saved Cinemas ({resolvedCinemas.items.length})
                    </h2>
                    <p className="text-xs text-[#8E98B2]">Stored locally · DEMO DATA</p>
                  </div>
                </div>
                {resolvedCinemas.items.length > 0 && (
                  <button
                    type="button"
                    onClick={clearCinemas}
                    className="text-xs font-medium text-[#9AA4BC] transition hover:text-red-300"
                  >
                    Clear cinemas
                  </button>
                )}
              </div>

              {resolvedCinemas.items.length === 0 ? (
                <div className="mt-6 flex flex-col items-center rounded-3xl border border-dashed border-white/15 bg-[#0B1020]/50 px-6 py-14 text-center">
                  <MapPin className="h-7 w-7 text-[#D4AF5F]/75" />
                  <p className="mt-4 font-display text-xl font-semibold text-[#F5F6FA]">
                    No saved cinemas yet
                  </p>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#9AA4BC]">
                    Bookmark your preferred demo venues on Cinema Discovery or a cinema detail page
                    for quick access to showtimes.
                  </p>
                  <Link
                    to="/cinemas"
                    className="bg-gold-gradient mt-5 inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-xs font-semibold text-[#080A12]"
                  >
                    Browse Cinemas
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              ) : (
                <div className="mt-6 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                  {resolvedCinemas.items.map((cinema) => {
                    const cityName =
                      cities.find((c) => c.id === cinema.cityId)?.name ?? cinema.cityId;
                    return (
                      <article
                        key={cinema.id}
                        className="card-surface-interactive flex h-full flex-col rounded-3xl p-6"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="rounded-full border border-[#D4AF5F]/30 bg-[#D4AF5F]/[0.08] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#F0D59B]">
                            DEMO DATA · {cityName}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeCinema(cinema.id)}
                            aria-label={`Remove ${cinema.name} from saved cinemas`}
                            title="Remove from saved cinemas"
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 text-[#9AA4BC] transition hover:border-red-400/40 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <Link
                          to={`/cinemas/${cinema.id}`}
                          className="mt-3 font-display text-2xl font-semibold text-[#F5F6FA] transition hover:text-[#F0D59B]"
                        >
                          {cinema.name}
                        </Link>
                        <p className="mt-1.5 inline-flex items-start gap-1.5 text-xs text-[#A4ADC2]">
                          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D4AF5F]" />
                          <span>{formatDemoAddress(cinema, cityName)}</span>
                        </p>

                        <div className="mt-4 flex flex-wrap gap-1.5">
                          {cinema.formats.map((fmt) => (
                            <span
                              key={fmt}
                              className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10.5px] text-[#D2D8E6]"
                            >
                              {fmt}
                            </span>
                          ))}
                        </div>

                        <div className="mt-auto flex items-end justify-between border-t border-white/[0.07] pt-4">
                          <div>
                            <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                              Distance
                            </p>
                            <p className="tabular-nums text-sm font-medium text-[#D2D8E6]">
                              {formatDistanceKm(cinema.distanceKm) ?? '—'}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-[10px] uppercase tracking-[0.14em] text-[#7D87A0]">
                              {(cinema.sourceMeta?.isDemo ?? cinema.isDemo)
                                ? 'Demo total from'
                                : 'Total from'}
                            </p>
                            <p className="tabular-nums text-xl font-bold text-gold-gradient">
                              {cinema.startingTotalInr !== null
                                ? formatInr(cinema.startingTotalInr)
                                : '—'}
                            </p>
                          </div>
                        </div>

                        <div className="mt-4 grid grid-cols-2 gap-2">
                          <Link
                            to={`/cinemas/${cinema.id}`}
                            className="inline-flex items-center justify-center rounded-full border border-white/12 bg-white/[0.04] py-2 text-xs font-semibold text-[#E8ECF5] transition hover:border-[#D4AF5F]/50 hover:text-[#F0D59B]"
                          >
                            View Cinema
                          </Link>
                          <Link
                            to={`/cinemas/${cinema.id}#showtimes`}
                            className="bg-gold-gradient inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-xs font-semibold text-[#080A12]"
                          >
                            <Ticket className="h-3.5 w-3.5" />
                            Showtimes
                          </Link>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </PageTransition>
  );
}
