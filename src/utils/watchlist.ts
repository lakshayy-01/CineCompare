export const MAX_WATCHLIST_ITEMS = 50;

export interface WatchlistState {
  movieSlugs: string[];
  cinemaIds: string[];
}

export interface SanitizedWatchlistResult {
  state: WatchlistState;
  droppedCount: number;
}

const VALID_ID_PATTERN = /^[a-z0-9][a-z0-9-_]{0,79}$/i;

function sanitizeIdList(raw: unknown): { list: string[]; dropped: number } {
  if (!Array.isArray(raw)) {
    return { list: [], dropped: raw === undefined ? 0 : 1 };
  }

  const seen = new Set<string>();
  const list: string[] = [];
  let dropped = 0;

  for (const entry of raw) {
    if (typeof entry !== 'string') {
      dropped++;
      continue;
    }
    const trimmed = entry.trim();
    if (!trimmed || !VALID_ID_PATTERN.test(trimmed) || seen.has(trimmed)) {
      dropped++;
      continue;
    }
    if (list.length >= MAX_WATCHLIST_ITEMS) {
      dropped++;
      continue;
    }
    seen.add(trimmed);
    list.push(trimmed);
  }

  return { list, dropped };
}

/**
 * Safely validates and normalizes persisted local watchlist state from localStorage.
 * Rejects malformed, duplicate, non-string, or over-cap entries without throwing.
 */
export function sanitizeWatchlistState(raw: unknown): SanitizedWatchlistResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      state: { movieSlugs: [], cinemaIds: [] },
      droppedCount: raw === null || raw === undefined ? 0 : 1,
    };
  }

  const obj = raw as Record<string, unknown>;
  const movies = sanitizeIdList(obj.movieSlugs);
  const cinemas = sanitizeIdList(obj.cinemaIds);

  return {
    state: {
      movieSlugs: movies.list,
      cinemaIds: cinemas.list,
    },
    droppedCount: movies.dropped + cinemas.dropped,
  };
}

/**
 * Adds an ID if absent, removes it if already present, prevents duplicates,
 * and enforces MAX_WATCHLIST_ITEMS cleanly.
 */
export function toggleSavedId(
  currentList: string[],
  rawId: string
): { list: string[]; saved: boolean; limitReached: boolean } {
  const id = rawId.trim();
  if (!id || !VALID_ID_PATTERN.test(id)) {
    return { list: currentList, saved: false, limitReached: false };
  }

  if (currentList.includes(id)) {
    return {
      list: currentList.filter((item) => item !== id),
      saved: false,
      limitReached: false,
    };
  }

  if (currentList.length >= MAX_WATCHLIST_ITEMS) {
    return { list: currentList, saved: false, limitReached: true };
  }

  return {
    list: [...currentList, id],
    saved: true,
    limitReached: false,
  };
}

/**
 * Separates valid saved items from unavailable or outdated IDs safely.
 */
export function resolveSavedItems<T>(
  ids: string[],
  lookup: (id: string) => T | undefined
): { items: T[]; missingIds: string[] } {
  const items: T[] = [];
  const missingIds: string[] = [];

  for (const id of ids) {
    const found = lookup(id);
    if (found) items.push(found);
    else missingIds.push(id);
  }

  return { items, missingIds };
}
