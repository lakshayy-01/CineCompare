import type { Movie, MovieFilterState, MovieSortKey } from '../types/cinecompare';

export const MOVIE_LANGUAGES = [
  'Hindi',
  'English',
  'Tamil',
  'Telugu',
  'Malayalam',
  'Kannada',
  'Punjabi',
  'Bengali',
] as const;

export const MOVIE_GENRES = [
  'Action',
  'Comedy',
  'Drama',
  'Thriller',
  'Horror',
  'Romance',
  'Sci-Fi',
  'Animation',
] as const;

export const MOVIE_SORT_OPTIONS: Array<{ value: MovieSortKey; label: string }> = [
  { value: 'featured', label: 'Featured & Popular' },
  { value: 'rating_desc', label: 'Highest Rated (Demo)' },
  { value: 'release_asc', label: 'Release Date' },
  { value: 'price_asc', label: 'Lowest Starting Price' },
  { value: 'runtime_asc', label: 'Shortest Runtime' },
];

export const DEFAULT_MOVIE_FILTERS: MovieFilterState = {
  query: '',
  language: 'All',
  genre: 'All',
  status: 'all',
  format: 'All',
  sortBy: 'featured',
};

export function getFeaturedMovies(movies: Movie[]): Movie[] {
  return movies.filter((m) => m.isFeatured);
}

export function getTrendingMovies(movies: Movie[]): Movie[] {
  return movies.filter((m) => m.isTrending);
}

export function getNowShowingInCity(movies: Movie[], cityId: string): Movie[] {
  return movies.filter(
    (m) => m.releaseStatus === 'now_showing' && m.availableCityIds.includes(cityId)
  );
}

export function getComingSoonMovies(movies: Movie[]): Movie[] {
  return [...movies]
    .filter((m) => m.releaseStatus === 'coming_soon')
    .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
}

export function isMovieInCity(movie: Movie, cityId: string): boolean {
  return movie.releaseStatus === 'now_showing' && movie.availableCityIds.includes(cityId);
}

/**
 * Pure, case-insensitive combined filtering and sorting engine.
 * Designed so UI components remain decoupled from catalog logic.
 */
export function filterAndSortMovies(
  movies: Movie[],
  filters: MovieFilterState,
  cityId?: string
): Movie[] {
  const q = filters.query.trim().toLowerCase();

  const filtered = movies.filter((movie) => {
    const queryOk =
      !q ||
      movie.title.toLowerCase().includes(q) ||
      movie.genres.some((g) => g.toLowerCase().includes(q)) ||
      movie.languages.some((l) => l.toLowerCase().includes(q)) ||
      movie.formats.some((f) => f.toLowerCase().includes(q)) ||
      movie.director.toLowerCase().includes(q) ||
      movie.cast.some((c) => c.toLowerCase().includes(q));

    const languageOk =
      filters.language === 'All' || movie.languages.includes(filters.language);

    const genreOk = filters.genre === 'All' || movie.genres.includes(filters.genre);

    const statusOk =
      filters.status === 'all' ||
      (filters.status === 'now_showing'
        ? cityId
          ? isMovieInCity(movie, cityId)
          : movie.releaseStatus === 'now_showing'
        : movie.releaseStatus === 'coming_soon');

    const formatOk =
      filters.format === 'All' ||
      movie.formats.includes(filters.format as Movie['formats'][number]);

    return queryOk && languageOk && genreOk && statusOk && formatOk;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'rating_desc': {
        // Unrated (upcoming) demo films gracefully sort below rated titles
        if (a.rating === null && b.rating === null) {
          return a.releaseDate.localeCompare(b.releaseDate);
        }
        if (a.rating === null) return 1;
        if (b.rating === null) return -1;
        return b.rating - a.rating;
      }
      case 'release_asc':
        return a.releaseDate.localeCompare(b.releaseDate);
      case 'price_asc': {
        const pA = a.startingPriceInr ?? Number.MAX_SAFE_INTEGER;
        const pB = b.startingPriceInr ?? Number.MAX_SAFE_INTEGER;
        return pA - pB;
      }
      case 'runtime_asc': {
        if (a.durationMinutes === null && b.durationMinutes === null) {
          return a.releaseDate.localeCompare(b.releaseDate);
        }
        if (a.durationMinutes === null) return 1;
        if (b.durationMinutes === null) return -1;
        return a.durationMinutes - b.durationMinutes;
      }
      case 'featured':
      default: {
        const score = (m: Movie) =>
          (m.isFeatured ? 4 : 0) +
          (m.isTrending ? 2 : 0) +
          (m.releaseStatus === 'now_showing' ? 1 : 0);
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return (b.rating ?? 0) - (a.rating ?? 0);
      }
    }
  });
}

export function getMovieSearchSuggestions(
  movies: Movie[],
  query: string,
  limit = 6
): Movie[] {
  const q = query.trim().toLowerCase();
  if (!q) return movies.slice(0, Math.min(limit, movies.length));

  const titleStartsWith: Movie[] = [];
  const titleContains: Movie[] = [];
  const metadataContains: Movie[] = [];

  for (const movie of movies) {
    const title = movie.title.toLowerCase();
    if (title.startsWith(q)) {
      titleStartsWith.push(movie);
    } else if (title.includes(q)) {
      titleContains.push(movie);
    } else if (
      movie.genres.some((g) => g.toLowerCase().includes(q)) ||
      movie.languages.some((l) => l.toLowerCase().includes(q)) ||
      movie.formats.some((f) => f.toLowerCase().includes(q)) ||
      movie.director.toLowerCase().includes(q) ||
      movie.cast.some((c) => c.toLowerCase().includes(q))
    ) {
      metadataContains.push(movie);
    }
  }

  return [...titleStartsWith, ...titleContains, ...metadataContains].slice(0, limit);
}

export function countMoviesByLanguage(movies: Movie[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const lang of MOVIE_LANGUAGES) {
    counts[lang] = movies.filter((m) => m.languages.includes(lang)).length;
  }
  return counts;
}

export function countMoviesByGenre(movies: Movie[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const genre of MOVIE_GENRES) {
    counts[genre] = movies.filter((m) => m.genres.includes(genre)).length;
  }
  return counts;
}

export function countActiveFilters(filters: MovieFilterState): number {
  let count = 0;
  if (filters.query.trim()) count++;
  if (filters.language !== 'All') count++;
  if (filters.genre !== 'All') count++;
  if (filters.status !== 'all') count++;
  if (filters.format !== 'All') count++;
  return count;
}
