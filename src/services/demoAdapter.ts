import {
  throwIfAborted,
  type CinemaDataAdapter,
  type LocationFilterContext,
} from './cinemaAdapter';
import {
  buildDealsForCity,
  createDemoSourceMeta,
  DEMO_DISCLAIMER,
  DEMO_MOVIES,
  enrichDemoMovie,
  generateCityShowtimesMap,
  generateDemoOffers,
  getDemoCitiesWithMeta,
  getDemoDates,
  resolveCinemaById,
  resolveCinemasForLocation,
} from '../data/demoData';
import { getMovieSearchSuggestions } from '../utils/movieDiscovery';

/**
 * Default illustrative demo adapter. Replace with an authorized partner API
 * implementation later without touching UI components.
 */
export const demoAdapter: CinemaDataAdapter = {
  sourceMode: 'illustrative-demo',
  disclaimer: DEMO_DISCLAIMER,

  async getCities(options) {
    throwIfAborted(options?.signal);
    return getDemoCitiesWithMeta();
  },

  async getDates(options) {
    throwIfAborted(options?.signal);
    return getDemoDates();
  },

  async getMovies(options) {
    throwIfAborted(options?.signal);
    const sourceMeta = createDemoSourceMeta();
    return DEMO_MOVIES.map((movie) =>
      enrichDemoMovie(movie, {
        cityId: options?.cityId,
        dateKey: options?.dateKey,
        sourceMeta,
      })
    );
  },

  async getMovieBySlug(slug: string, options) {
    throwIfAborted(options?.signal);
    const found = DEMO_MOVIES.find((m) => m.slug === slug);
    if (!found) return undefined;
    return enrichDemoMovie(found, {
      cityId: options?.cityId,
      dateKey: options?.dateKey,
    });
  },

  async getCinemasByCity(location: string | LocationFilterContext) {
    if (typeof location === 'string') {
      return resolveCinemasForLocation({ cityId: location });
    }
    throwIfAborted(location.signal);
    return resolveCinemasForLocation(location);
  },

  async getCinemaById(cinemaId, origin, options) {
    throwIfAborted(options?.signal);
    return resolveCinemaById(cinemaId, origin);
  },

  async getShowtimesByCity(params) {
    throwIfAborted(params.signal);
    return generateCityShowtimesMap(params);
  },

  async getShowtimesForCinema({ cinemaId, dateKey, origin, signal }) {
    throwIfAborted(signal);
    const cinema = resolveCinemaById(cinemaId, origin);
    if (!cinema) return [];
    const map = generateCityShowtimesMap({
      cityId: cinema.cityId,
      dateKey,
      coordinates: origin?.coordinates,
      originLabel: origin?.originLabel,
    });
    return map[cinemaId] ?? [];
  },

  async getShowtimeOffers({
    movieId,
    cityId,
    dateKey,
    language,
    locality,
    coordinates,
    originLabel,
    signal,
  }) {
    throwIfAborted(signal);
    const movie = DEMO_MOVIES.find((m) => m.id === movieId);
    if (!movie) return [];
    return generateDemoOffers({
      movie,
      cityId,
      dateKey,
      language,
      locality,
      coordinates,
      originLabel,
    });
  },

  async getDealsByCity(cityId: string, locality?: string, options?) {
    throwIfAborted(options?.signal);
    return buildDealsForCity(cityId, locality);
  },

  async search(query: string, cityId: string, options) {
    throwIfAborted(options?.signal);
    const q = query.trim().toLowerCase();
    const sourceMeta = createDemoSourceMeta();
    const enrichedMovies = DEMO_MOVIES.map((movie) =>
      enrichDemoMovie(movie, { cityId, sourceMeta })
    );
    const cityCinemas = resolveCinemasForLocation({
      cityId,
      locality: options?.locality,
      coordinates: options?.coordinates,
      originLabel: options?.originLabel,
    });

    if (!q) {
      return {
        movies: enrichedMovies.slice(0, 4),
        cinemas: cityCinemas.slice(0, 4),
      };
    }

    const movies = getMovieSearchSuggestions(enrichedMovies, q, 8);

    const cinemas = cityCinemas.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.area.toLowerCase().includes(q) ||
        c.formats.some((f) => f.toLowerCase().includes(q))
    );

    return { movies, cinemas };
  },
};
