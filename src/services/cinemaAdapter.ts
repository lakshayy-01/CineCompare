import type {
  Cinema,
  CinemaShowtimeEntry,
  City,
  DateOption,
  DealHighlight,
  Movie,
  ShowtimeOffer,
} from '../types/cinecompare';
import type { Coordinates } from '../utils/distance';

export interface AdapterRequestOptions {
  signal?: AbortSignal;
}

export interface MovieQueryOptions extends AdapterRequestOptions {
  cityId?: string;
  dateKey?: string;
}

export interface LocationFilterContext extends AdapterRequestOptions {
  cityId: string;
  locality?: string;
  coordinates?: Coordinates;
  originLabel?: string;
}

export function createAbortError(message = 'The operation was aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/**
 * Adapter contract designed so authorized cinema/ticketing APIs can be
 * plugged in later without changing any React UI components.
 * All methods accept an optional AbortSignal to cancel stale requests.
 */
export interface CinemaDataAdapter {
  readonly sourceMode: 'illustrative-demo' | 'authorized-live' | 'unconfigured-proxy';
  readonly disclaimer: string;

  getCities(options?: AdapterRequestOptions): Promise<City[]>;
  getDates(options?: AdapterRequestOptions): Promise<DateOption[]>;
  getMovies(options?: MovieQueryOptions): Promise<Movie[]>;
  getMovieBySlug(slug: string, options?: MovieQueryOptions): Promise<Movie | undefined>;
  getCinemasByCity(location: string | LocationFilterContext): Promise<Cinema[]>;
  getCinemaById(
    cinemaId: string,
    origin?: { coordinates?: Coordinates; originLabel?: string },
    options?: AdapterRequestOptions
  ): Promise<Cinema | undefined>;
  getShowtimeOffers(params: {
    movieId: string;
    cityId: string;
    dateKey: string;
    language?: string;
    locality?: string;
    coordinates?: Coordinates;
    originLabel?: string;
    signal?: AbortSignal;
  }): Promise<ShowtimeOffer[]>;
  getShowtimesByCity(params: {
    cityId: string;
    dateKey: string;
    locality?: string;
    coordinates?: Coordinates;
    originLabel?: string;
    signal?: AbortSignal;
  }): Promise<Record<string, CinemaShowtimeEntry[]>>;
  getShowtimesForCinema(params: {
    cinemaId: string;
    dateKey: string;
    origin?: { coordinates?: Coordinates; originLabel?: string };
    signal?: AbortSignal;
  }): Promise<CinemaShowtimeEntry[]>;
  getDealsByCity(
    cityId: string,
    locality?: string,
    options?: AdapterRequestOptions
  ): Promise<DealHighlight[]>;
  search(
    query: string,
    cityId: string,
    options?: {
      locality?: string;
      coordinates?: Coordinates;
      originLabel?: string;
      signal?: AbortSignal;
    }
  ): Promise<{
    movies: Movie[];
    cinemas: Cinema[];
  }>;
}
