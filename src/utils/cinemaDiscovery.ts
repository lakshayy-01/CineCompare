import type {
  Cinema,
  CinemaDiscoveryItem,
  CinemaFilterState,
  CinemaShowtimeEntry,
  DateOption,
  Movie,
  SelectedComparisonItem,
  ShowtimePeriod,
} from '../types/cinecompare';
import { getTodayIstDateKey } from './dates';
import { getNowShowingInCity } from './movieDiscovery';

export const SHOWTIME_PERIODS: Array<{ value: 'all' | ShowtimePeriod; label: string }> = [
  { value: 'all', label: 'Any Time' },
  { value: 'Morning', label: 'Morning' },
  { value: 'Matinee', label: 'Matinee' },
  { value: 'Evening', label: 'Evening' },
  { value: 'Night', label: 'Night' },
];

export const DISTANCE_OPTIONS: Array<{ value: string; label: string; km: number | null }> = [
  { value: 'all', label: 'Any Distance', km: null },
  { value: '3', label: 'Within 3 km', km: 3 },
  { value: '5', label: 'Within 5 km', km: 5 },
  { value: '10', label: 'Within 10 km', km: 10 },
  { value: '15', label: 'Within 15 km', km: 15 },
];

export function createDefaultCinemaFilters(dateKey: string = getTodayIstDateKey()): CinemaFilterState {
  return {
    query: '',
    movieId: 'all',
    language: 'All',
    dateKey,
    period: 'all',
    maxDistanceKm: null,
    sortBy: 'distance_asc',
  };
}

export const DEFAULT_CINEMA_FILTERS: CinemaFilterState = createDefaultCinemaFilters();

export function formatDemoAddress(cinema: Cinema, cityName: string): string {
  if (cinema.address) return cinema.address;
  return `${cinema.area}, ${cityName} (Illustrative demo location)`;
}

/**
 * Generates an approximate map link strictly when valid numeric coordinates exist.
 * Never fabricates street-level partner links.
 */
export function buildDirectionsUrl(cinema: Cinema): string | null {
  const { lat, lng } = cinema.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)},${lng.toFixed(5)}`;
}

export function formatDateLabel(dateOption?: DateOption): string {
  if (!dateOption) return 'Today';
  return `${dateOption.dayLabel}, ${dateOption.dateNum} ${dateOption.monthLabel}`;
}

export function toComparisonItem(entry: CinemaShowtimeEntry): SelectedComparisonItem {
  return {
    key: entry.key,
    movieId: entry.movie.id,
    movieTitle: entry.movie.title,
    moviePosterUrl: entry.movie.posterUrl,
    movieSlug: entry.movie.slug,
    language: entry.language,
    cinemaId: entry.cinema.id,
    cinemaName: entry.cinema.name,
    cinemaArea: entry.cinema.area,
    cityId: entry.cityId,
    distanceKm: entry.cinema.distanceKm,
    dateKey: entry.dateKey,
    slot: entry.slot,
    isDemo: entry.sourceMeta?.isDemo ?? entry.cinema.isDemo,
    sourceMeta: entry.sourceMeta,
  };
}

export function countActiveCinemaFilters(
  filters: CinemaFilterState,
  defaultDateKey: string = getTodayIstDateKey()
): number {
  let count = 0;
  if (filters.query.trim()) count++;
  if (filters.movieId !== 'all') count++;
  if (filters.language !== 'All') count++;
  if (filters.dateKey !== defaultDateKey) count++;
  if (filters.period !== 'all') count++;
  if (filters.maxDistanceKm !== null) count++;
  return count;
}

/**
 * Pure filtering, showtime aggregation, and sorting engine for cinema discovery.
 * Keeps UI components completely decoupled from business rules.
 */
export function buildCinemaDiscoveryItems(params: {
  cinemas: Cinema[];
  cityName: string;
  cityId: string;
  movies: Movie[];
  showtimesByCinema: Record<string, CinemaShowtimeEntry[]>;
  filters: CinemaFilterState;
}): CinemaDiscoveryItem[] {
  const { cinemas, cityName, cityId, movies, showtimesByCinema, filters } = params;
  const q = filters.query.trim().toLowerCase();
  const cityMovies = getNowShowingInCity(movies, cityId);

  const items: CinemaDiscoveryItem[] = [];

  for (const cinema of cinemas) {
    const displayAddress = formatDemoAddress(cinema, cityName);

    const queryOk =
      !q ||
      cinema.name.toLowerCase().includes(q) ||
      cinema.area.toLowerCase().includes(q) ||
      cityName.toLowerCase().includes(q) ||
      displayAddress.toLowerCase().includes(q) ||
      (cinema.brand?.toLowerCase().includes(q) ?? false);

    if (!queryOk) continue;

    if (
      filters.maxDistanceKm !== null &&
      Number.isFinite(cinema.distanceKm) &&
      cinema.distanceKm > filters.maxDistanceKm
    ) {
      continue;
    }

    const allEntries = showtimesByCinema[cinema.id] ?? [];
    const matchingEntries = allEntries.filter((entry) => {
      const movieOk = filters.movieId === 'all' || entry.movie.id === filters.movieId;
      const langOk = filters.language === 'All' || entry.language === filters.language;
      const periodOk = filters.period === 'all' || entry.slot.period === filters.period;
      return movieOk && langOk && periodOk;
    });

    // If any movie/language/time filter is active, hide cinemas with 0 matching showtimes
    const hasShowtimeFilter =
      filters.movieId !== 'all' || filters.language !== 'All' || filters.period !== 'all';
    if (hasShowtimeFilter && matchingEntries.length === 0) {
      continue;
    }

    const uniqueMovieIds = new Set(matchingEntries.map((e) => e.movie.id));
    const matchingMovies = cityMovies.filter((m) => uniqueMovieIds.has(m.id));
    const numericFinals = matchingEntries
      .map((e) => e.slot.finalPayableInr)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const lowestFinalPriceInr =
      numericFinals.length > 0 ? Math.min(...numericFinals) : null;

    items.push({
      cinema,
      cityName,
      displayAddress,
      matchingMovies,
      matchingShowtimeCount: matchingEntries.length,
      lowestFinalPriceInr,
      directionsUrl: buildDirectionsUrl(cinema),
    });
  }

  return items.sort((a, b) => {
    if (filters.sortBy === 'name_asc') {
      return a.cinema.name.localeCompare(b.cinema.name);
    }
    if (a.cinema.isInSelectedLocality !== b.cinema.isInSelectedLocality) {
      return a.cinema.isInSelectedLocality ? -1 : 1;
    }
    return a.cinema.distanceKm - b.cinema.distanceKm;
  });
}
