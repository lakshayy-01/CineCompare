import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  MAX_WATCHLIST_ITEMS,
  sanitizeWatchlistState,
  toggleSavedId,
} from '../utils/watchlist';

const STORAGE_KEY = 'cinecompare.watchlist.v1';

interface WatchlistContextValue {
  savedMovieSlugs: string[];
  savedCinemaIds: string[];
  totalSavedCount: number;
  maxItemsPerCategory: number;
  droppedPersistedCount: number;
  clearDroppedNotice: () => void;
  isMovieSaved: (slug: string) => boolean;
  isCinemaSaved: (cinemaId: string) => boolean;
  toggleMovie: (slug: string) => { saved: boolean; limitReached: boolean };
  toggleCinema: (cinemaId: string) => { saved: boolean; limitReached: boolean };
  removeMovie: (slug: string) => void;
  removeCinema: (cinemaId: string) => void;
  clearMovies: () => void;
  clearCinemas: () => void;
  clearAll: () => void;
  pruneMissingIds: (missingMovieSlugs: string[], missingCinemaIds: string[]) => void;
}

const WatchlistContext = createContext<WatchlistContextValue | undefined>(undefined);

function loadPersistedWatchlist(): {
  movieSlugs: string[];
  cinemaIds: string[];
  droppedCount: number;
} {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { movieSlugs: [], cinemaIds: [], droppedCount: 0 };
    const parsed = JSON.parse(raw) as unknown;
    const { state, droppedCount } = sanitizeWatchlistState(parsed);
    return {
      movieSlugs: state.movieSlugs,
      cinemaIds: state.cinemaIds,
      droppedCount,
    };
  } catch {
    return { movieSlugs: [], cinemaIds: [], droppedCount: 1 };
  }
}

/**
 * Local device-only watchlist for demo movies and cinemas.
 * Persists strictly in browser localStorage — no accounts or cloud sync.
 */
export function WatchlistProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<{
    movieSlugs: string[];
    cinemaIds: string[];
    droppedCount: number;
  } | null>(null);
  if (!initialRef.current) {
    initialRef.current = loadPersistedWatchlist();
  }

  const [savedMovieSlugs, setSavedMovieSlugs] = useState<string[]>(initialRef.current.movieSlugs);
  const [savedCinemaIds, setSavedCinemaIds] = useState<string[]>(initialRef.current.cinemaIds);
  const [droppedPersistedCount, setDroppedPersistedCount] = useState<number>(
    initialRef.current.droppedCount
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          movieSlugs: savedMovieSlugs,
          cinemaIds: savedCinemaIds,
        })
      );
    } catch {
      // Ignore storage quota or private-mode errors gracefully
    }
  }, [savedMovieSlugs, savedCinemaIds]);

  const toggleMovie = useCallback(
    (slug: string) => {
      const result = toggleSavedId(savedMovieSlugs, slug);
      setSavedMovieSlugs(result.list);
      return { saved: result.saved, limitReached: result.limitReached };
    },
    [savedMovieSlugs]
  );

  const toggleCinema = useCallback(
    (cinemaId: string) => {
      const result = toggleSavedId(savedCinemaIds, cinemaId);
      setSavedCinemaIds(result.list);
      return { saved: result.saved, limitReached: result.limitReached };
    },
    [savedCinemaIds]
  );

  const removeMovie = useCallback((slug: string) => {
    setSavedMovieSlugs((prev) => prev.filter((item) => item !== slug));
  }, []);

  const removeCinema = useCallback((cinemaId: string) => {
    setSavedCinemaIds((prev) => prev.filter((item) => item !== cinemaId));
  }, []);

  const clearMovies = useCallback(() => setSavedMovieSlugs([]), []);
  const clearCinemas = useCallback(() => setSavedCinemaIds([]), []);
  const clearAll = useCallback(() => {
    setSavedMovieSlugs([]);
    setSavedCinemaIds([]);
    setDroppedPersistedCount(0);
  }, []);

  const pruneMissingIds = useCallback(
    (missingMovieSlugs: string[], missingCinemaIds: string[]) => {
      if (missingMovieSlugs.length > 0) {
        const miss = new Set(missingMovieSlugs);
        setSavedMovieSlugs((prev) => prev.filter((s) => !miss.has(s)));
      }
      if (missingCinemaIds.length > 0) {
        const miss = new Set(missingCinemaIds);
        setSavedCinemaIds((prev) => prev.filter((c) => !miss.has(c)));
      }
    },
    []
  );

  const value = useMemo<WatchlistContextValue>(
    () => ({
      savedMovieSlugs,
      savedCinemaIds,
      totalSavedCount: savedMovieSlugs.length + savedCinemaIds.length,
      maxItemsPerCategory: MAX_WATCHLIST_ITEMS,
      droppedPersistedCount,
      clearDroppedNotice: () => setDroppedPersistedCount(0),
      isMovieSaved: (slug: string) => savedMovieSlugs.includes(slug),
      isCinemaSaved: (cinemaId: string) => savedCinemaIds.includes(cinemaId),
      toggleMovie,
      toggleCinema,
      removeMovie,
      removeCinema,
      clearMovies,
      clearCinemas,
      clearAll,
      pruneMissingIds,
    }),
    [
      savedMovieSlugs,
      savedCinemaIds,
      droppedPersistedCount,
      toggleMovie,
      toggleCinema,
      removeMovie,
      removeCinema,
      clearMovies,
      clearCinemas,
      clearAll,
      pruneMissingIds,
    ]
  );

  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}

export function useWatchlist() {
  const ctx = useContext(WatchlistContext);
  if (!ctx) throw new Error('useWatchlist must be used within WatchlistProvider');
  return ctx;
}
