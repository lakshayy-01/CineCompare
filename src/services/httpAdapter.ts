import {
  createAbortError,
  type CinemaDataAdapter,
  type LocationFilterContext,
} from './cinemaAdapter';
import type {
  Cinema,
  CinemaShowtimeEntry,
  City,
  DateOption,
  DealHighlight,
  Movie,
  ShowtimeOffer,
} from '../types/cinecompare';

export class HttpAdapterError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly isUnconfigured: boolean;

  constructor(status: number, endpoint: string, message: string) {
    super(message);
    this.name = 'HttpAdapterError';
    this.status = status;
    this.endpoint = endpoint;
    this.isUnconfigured = status === 501;
  }
}

export interface HttpAdapterOptions {
  baseUrl: string;
  timeoutMs?: number;
}

/**
 * HTTP client implementation of CinemaDataAdapter targeting the CineCompare
 * backend proxy skeleton (server/cinemaProxySkeleton.mjs).
 * Never returns fabricated live cinema data on error or 501 responses.
 */
export function createHttpCinemaAdapter(options: HttpAdapterOptions): CinemaDataAdapter {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? 8000;

  async function request<T>(
    path: string,
    params?: Record<string, string | number | undefined>,
    externalSignal?: AbortSignal
  ): Promise<T> {
    if (externalSignal?.aborted) {
      throw createAbortError();
    }

    const url = new URL(`${baseUrl}${path}`, baseUrl.startsWith('http') ? undefined : 'http://localhost');
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const finalUrl = baseUrl.startsWith('http')
      ? url.toString()
      : `${url.pathname}${url.search}`;

    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => {
      controller.abort();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetch(finalUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (!response.ok) {
        let serverMessage = `Proxy request failed with HTTP ${response.status}.`;
        try {
          const body = (await response.json()) as { error?: string; message?: string };
          if (body.message) serverMessage = body.message;
          else if (body.error) serverMessage = body.error;
        } catch {
          // Keep default status message
        }
        throw new HttpAdapterError(response.status, path, serverMessage);
      }

      return (await response.json()) as T;
    } catch (err) {
      if (err instanceof HttpAdapterError) throw err;
      if ((err as Error)?.name === 'AbortError') {
        if (externalSignal?.aborted && !timedOut) {
          throw createAbortError();
        }
        throw new HttpAdapterError(504, path, `Proxy request timed out after ${timeoutMs}ms.`);
      }
      throw new HttpAdapterError(0, path, (err as Error)?.message || 'Network error reaching proxy.');
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  return {
    sourceMode: 'unconfigured-proxy',
    disclaimer:
      'Connected via backend proxy skeleton. No authorized cinema API provider is configured unless explicitly provisioned server-side.',

    getCities: (opts) => request<City[]>('/cities', undefined, opts?.signal),
    getDates: (opts) => request<DateOption[]>('/dates', undefined, opts?.signal),
    getMovies: (opts) =>
      request<Movie[]>(
        '/movies',
        { cityId: opts?.cityId, dateKey: opts?.dateKey },
        opts?.signal
      ),
    getMovieBySlug: (slug, opts) =>
      request<Movie | undefined>(
        `/movies/${encodeURIComponent(slug)}`,
        { cityId: opts?.cityId, dateKey: opts?.dateKey },
        opts?.signal
      ),
    getCinemasByCity: (location: string | LocationFilterContext) => {
      if (typeof location === 'string') {
        return request<Cinema[]>('/cinemas', { cityId: location });
      }
      return request<Cinema[]>(
        '/cinemas',
        {
          cityId: location.cityId,
          locality: location.locality,
          lat: location.coordinates?.lat,
          lng: location.coordinates?.lng,
          originLabel: location.originLabel,
        },
        location.signal
      );
    },
    getCinemaById: (cinemaId, origin, opts) =>
      request<Cinema | undefined>(
        `/cinemas/${encodeURIComponent(cinemaId)}`,
        {
          lat: origin?.coordinates?.lat,
          lng: origin?.coordinates?.lng,
          originLabel: origin?.originLabel,
        },
        opts?.signal
      ),
    getShowtimeOffers: (params) =>
      request<ShowtimeOffer[]>(
        '/showtimes',
        {
          movieId: params.movieId,
          cityId: params.cityId,
          dateKey: params.dateKey,
          language: params.language,
          locality: params.locality,
          lat: params.coordinates?.lat,
          lng: params.coordinates?.lng,
          originLabel: params.originLabel,
        },
        params.signal
      ),
    getShowtimesByCity: (params) =>
      request<Record<string, CinemaShowtimeEntry[]>>(
        '/city-showtimes',
        {
          cityId: params.cityId,
          dateKey: params.dateKey,
          locality: params.locality,
          lat: params.coordinates?.lat,
          lng: params.coordinates?.lng,
          originLabel: params.originLabel,
        },
        params.signal
      ),
    getShowtimesForCinema: (params) =>
      request<CinemaShowtimeEntry[]>(
        `/cinemas/${encodeURIComponent(params.cinemaId)}/showtimes`,
        {
          dateKey: params.dateKey,
          lat: params.origin?.coordinates?.lat,
          lng: params.origin?.coordinates?.lng,
          originLabel: params.origin?.originLabel,
        },
        params.signal
      ),
    getDealsByCity: (cityId, locality, opts) =>
      request<DealHighlight[]>('/deals', { cityId, locality }, opts?.signal),
    search: (query, cityId, opts) =>
      request<{ movies: Movie[]; cinemas: Cinema[] }>(
        '/search',
        {
          q: query,
          cityId,
          locality: opts?.locality,
          lat: opts?.coordinates?.lat,
          lng: opts?.coordinates?.lng,
          originLabel: opts?.originLabel,
        },
        opts?.signal
      ),
  };
}
