import {
  isRetryableError,
  sanitizeBookingUrl,
  sanitizeErrorMessage,
  VERIFIED_IN_CBFC_LABELS,
} from '../contracts.mjs';
import { getTodayIstDateKey, isValidIsoDateKey, toSlug } from '../normalizer.mjs';
import { computeBackoffMs, createRateLimiter, sleepWithSignal } from '../rateLimiter.mjs';

export { VERIFIED_IN_CBFC_LABELS };

export const TMDB_PROVIDER_NAME = 'tmdb';
export const TMDB_DISPLAY_NAME = 'TMDB (Movie Metadata Only)';
export const TMDB_DEFAULT_API_BASE_URL = 'https://api.themoviedb.org/3';
export const TMDB_DEFAULT_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p';
export const TMDB_ATTRIBUTION_TEXT =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';
export const TMDB_ATTRIBUTION_URL = 'https://www.themoviedb.org/';

const ISO_LANG_LABELS = {
  en: 'English',
  hi: 'Hindi',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  pa: 'Punjabi',
  bn: 'Bengali',
  mr: 'Marathi',
  gu: 'Gujarati',
  or: 'Odia',
  ur: 'Urdu',
};

const SAFE_IMAGE_PATH_RE = /^\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i;

/**
 * Extracts an exact verified Indian CBFC certification from TMDB
 * `release_dates.results` (iso_3166_1 === 'IN' only). Never maps or invents labels.
 */
export function extractExactIndianCertification(releaseDatesPayload) {
  const results = releaseDatesPayload?.results;
  if (!Array.isArray(results)) return null;
  const indiaEntry = results.find((entry) => entry?.iso_3166_1 === 'IN');
  if (!indiaEntry || !Array.isArray(indiaEntry.release_dates)) return null;

  for (const rel of indiaEntry.release_dates) {
    if (typeof rel?.certification !== 'string') continue;
    const exact = rel.certification.trim();
    if (VERIFIED_IN_CBFC_LABELS.has(exact)) {
      return exact;
    }
  }
  return null;
}

function extractDirector(creditsPayload) {
  const crew = creditsPayload?.crew;
  if (!Array.isArray(crew)) return '';
  const dir = crew.find((member) => member?.job === 'Director' && typeof member?.name === 'string' && member.name.trim());
  return dir ? dir.name.trim() : '';
}

function extractTopCast(creditsPayload, limit = 5) {
  const cast = creditsPayload?.cast;
  if (!Array.isArray(cast)) return [];
  return cast
    .filter((member) => typeof member?.name === 'string' && member.name.trim())
    .slice(0, limit)
    .map((member) => member.name.trim());
}

export class TmdbConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TmdbConfigError';
    this.code = code;
    this.retryable = false;
  }
}

export class TmdbRequestError extends Error {
  constructor(status, code, message, retryable = false) {
    super(message);
    this.name = 'TmdbRequestError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * Checks whether TMDB credentials AND commercial licensing acknowledgement
 * are explicitly configured server-side. Never logs or returns the token itself.
 */
export function getTmdbConfigStatus(env = process.env, overrides = {}) {
  const token = (overrides.apiReadToken ?? env.TMDB_API_READ_TOKEN ?? '').trim();
  const commercialAckRaw =
    overrides.commercialLicenseVerified !== undefined
      ? String(overrides.commercialLicenseVerified)
      : String(env.TMDB_COMMERCIAL_LICENSE_VERIFIED ?? '');
  const commercialLicenseVerified = commercialAckRaw.trim().toLowerCase() === 'true';

  if (!token) {
    return {
      configured: false,
      code: 'MISSING_CREDENTIALS',
      message:
        'TMDB integration is disabled: TMDB_API_READ_TOKEN is not configured server-side. Obtain authorized TMDB credentials and verify applicable commercial licensing terms before activation.',
    };
  }

  if (!commercialLicenseVerified) {
    return {
      configured: false,
      code: 'COMMERCIAL_LICENSE_UNVERIFIED',
      message:
        'TMDB integration is disabled: API access alone does not grant commercial-use rights. Verify TMDB licensing terms (and obtain a commercial agreement if monetizing) before setting TMDB_COMMERCIAL_LICENSE_VERIFIED=true.',
    };
  }

  return {
    configured: true,
    code: 'OK',
    message: 'TMDB server-side credentials and licensing acknowledgement are configured.',
  };
}

function assertSafeImageUrl(rawPath, imageBaseUrl, sizeSegment) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || !SAFE_IMAGE_PATH_RE.test(trimmed)) return null;
  const base = imageBaseUrl.replace(/\/+$/, '');
  return sanitizeBookingUrl(`${base}/${sizeSegment}${trimmed}`);
}

function normalizeLanguageCode(code) {
  if (typeof code !== 'string' || !code.trim()) return null;
  const lower = code.trim().toLowerCase();
  return ISO_LANG_LABELS[lower] ?? lower.toUpperCase();
}

/**
 * Validates and normalizes a raw TMDB movie payload into CineCompare's
 * metadata-only provider format. Never invents missing ratings, runtimes,
 * certifications, release dates, synopses, or cinema prices/showtimes.
 */
export function normalizeTmdbMovie(raw, options = {}) {
  if (!raw || typeof raw !== 'object') {
    const err = new Error('TMDB movie payload must be an object.');
    err.name = 'ValidationError';
    throw err;
  }

  const numericId = Number(raw.id);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    const err = new Error(`Invalid TMDB movie id: ${raw.id}`);
    err.name = 'ValidationError';
    throw err;
  }

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) {
    const err = new Error(`TMDB movie ${numericId} is missing a non-empty title.`);
    err.name = 'ValidationError';
    throw err;
  }

  const releaseDateRaw = typeof raw.release_date === 'string' ? raw.release_date.trim() : '';
  if (!isValidIsoDateKey(releaseDateRaw)) {
    const err = new Error(
      `TMDB movie ${numericId} ("${title}") is missing a valid YYYY-MM-DD release_date.`
    );
    err.name = 'ValidationError';
    throw err;
  }

  const imageBaseUrl = options.imageBaseUrl ?? TMDB_DEFAULT_IMAGE_BASE_URL;
  const todayIst = options.todayIst ?? getTodayIstDateKey();
  const fetchedAt = options.fetchedAt ?? new Date().toISOString();
  const genreMap = options.genreMap instanceof Map ? options.genreMap : new Map();

  // Extract genres from either detail objects (`genres`) or list IDs (`genre_ids`)
  const genres = [];
  const seenGenres = new Set();
  const pushGenre = (name) => {
    if (typeof name !== 'string') return;
    const clean = name.trim();
    if (!clean || seenGenres.has(clean.toLowerCase())) return;
    seenGenres.add(clean.toLowerCase());
    genres.push(clean);
  };
  if (Array.isArray(raw.genres)) {
    for (const g of raw.genres) pushGenre(g?.name);
  }
  if (Array.isArray(raw.genre_ids)) {
    for (const id of raw.genre_ids) {
      if (genreMap.has(id)) pushGenre(genreMap.get(id));
    }
  }

  const primaryLanguage = normalizeLanguageCode(raw.original_language);
  const originalLanguage =
    typeof raw.original_language === 'string' && /^[a-z]{2,3}$/i.test(raw.original_language.trim())
      ? raw.original_language.trim().toLowerCase()
      : null;
  const posterPath =
    typeof raw.poster_path === 'string' && SAFE_IMAGE_PATH_RE.test(raw.poster_path.trim())
      ? raw.poster_path.trim()
      : null;
  const backdropPath =
    typeof raw.backdrop_path === 'string' && SAFE_IMAGE_PATH_RE.test(raw.backdrop_path.trim())
      ? raw.backdrop_path.trim()
      : null;
  const overview = typeof raw.overview === 'string' ? raw.overview.trim() : '';
  const rating =
    typeof raw.vote_average === 'number' &&
    Number.isFinite(raw.vote_average) &&
    raw.vote_average > 0 &&
    raw.vote_average <= 10
      ? Math.round(raw.vote_average * 10) / 10
      : null;

  const durationMinutes =
    typeof raw.runtime === 'number' &&
    Number.isInteger(raw.runtime) &&
    raw.runtime > 0
      ? raw.runtime
      : null;

  const releaseStatus =
    options.releaseStatusHint === 'coming_soon' || releaseDateRaw > todayIst
      ? 'coming_soon'
      : 'now_showing';

  const externalId = String(numericId);
  const safeSlugBase = toSlug(title) || 'movie';
  const tagline = typeof raw.tagline === 'string' ? raw.tagline.trim() : '';
  const certification = extractExactIndianCertification(raw.release_dates);
  const director = extractDirector(raw.credits);
  const cast = extractTopCast(raw.credits, 5);

  return {
    externalId,
    movieKey: `${TMDB_PROVIDER_NAME}-${externalId}`,
    slug: `${safeSlugBase}-${TMDB_PROVIDER_NAME}-${externalId}`,
    title,
    tagline,
    overview,
    releaseDate: releaseDateRaw,
    releaseStatus,
    genres,
    originalLanguage,
    primaryLanguage,
    languages: primaryLanguage ? [primaryLanguage] : [],
    posterPath,
    backdropPath,
    posterUrl: assertSafeImageUrl(raw.poster_path, imageBaseUrl, 'w500'),
    backdropUrl: assertSafeImageUrl(raw.backdrop_path, imageBaseUrl, 'w1280'),
    rating,
    durationMinutes,
    certification, // Exact verified IN CBFC label only, or null (never fabricated/mapped)
    director,
    cast,
    seedBasePricePaise: null, // Metadata provider never supplies ticket prices
    dataSource: 'provider',
    isDemo: false,
    providerName: TMDB_PROVIDER_NAME,
    sourceMeta: {
      isDemo: false,
      providerName: TMDB_PROVIDER_NAME,
      fetchedAt,
      isStale: false,
      attributionText: TMDB_ATTRIBUTION_TEXT,
      attributionUrl: TMDB_ATTRIBUTION_URL,
      pricingCompleteness: 'none',
    },
  };
}

/**
 * Creates a server-only TMDB metadata provider connector.
 * Disabled cleanly when TMDB_API_READ_TOKEN or TMDB_COMMERCIAL_LICENSE_VERIFIED
 * are missing — never makes unauthorized live calls and never returns fake data.
 */
export function createTmdbMetadataConnector(options = {}) {
  const env = options.env ?? process.env;
  const apiBaseUrl = (options.apiBaseUrl ?? env.TMDB_API_BASE_URL ?? TMDB_DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const imageBaseUrl = (options.imageBaseUrl ?? env.TMDB_IMAGE_BASE_URL ?? TMDB_DEFAULT_IMAGE_BASE_URL).replace(/\/+$/, '');
  const token = (options.apiReadToken ?? env.TMDB_API_READ_TOKEN ?? '').trim();
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.round(options.timeoutMs) : 6000;
  const maxRetries =
    Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : 2;
  const retryBackoffBaseMs = options.retryBackoffBaseMs ?? 200;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const rateLimiter = options.rateLimiter ?? createRateLimiter({ minIntervalMs: options.minIntervalMs ?? 250 });
  const region = options.region ?? env.TMDB_REGION ?? 'IN';
  const language = options.language ?? env.TMDB_LANGUAGE ?? 'en-IN';
  const rawMaxPages = options.maxPages ?? (env.TMDB_MAX_PAGES ? Number(env.TMDB_MAX_PAGES) : 1);
  const maxPages =
    Number.isInteger(rawMaxPages) && rawMaxPages > 0 ? Math.min(5, rawMaxPages) : 1;
  const enrichDetails =
    options.enrichDetails !== undefined
      ? Boolean(options.enrichDetails)
      : String(env.TMDB_ENRICH_DETAILS ?? '').trim().toLowerCase() === 'true';
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => new Date();

  function assertConfigured() {
    const status = getTmdbConfigStatus(env, {
      apiReadToken: token,
      commercialLicenseVerified: options.commercialLicenseVerified,
    });
    if (!status.configured) {
      throw new TmdbConfigError(status.code, status.message);
    }
  }

  async function requestJson(endpointPath, params = {}, externalSignal) {
    assertConfigured();

    if (typeof fetchFn !== 'function') {
      throw new TmdbConfigError('FETCH_UNAVAILABLE', 'Global fetch is unavailable in this runtime.');
    }

    const url = new URL(`${apiBaseUrl}${endpointPath}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    let attempt = 0;
    let lastError = null;

    while (attempt <= maxRetries) {
      attempt++;
      await rateLimiter.wait(externalSignal);

      const controller = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => controller.abort();
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const res = await fetchFn(url.toString(), {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
          signal: controller.signal,
        });

        if (!res.ok) {
          const status = res.status;
          let errorCode = `HTTP_${status}`;
          let message = `TMDB request failed with HTTP ${status}.`;
          if (status === 401 || status === 403) {
            errorCode = 'UNAUTHORIZED';
            message =
              'TMDB rejected the configured server-side credentials. Verify TMDB_API_READ_TOKEN and authorization status.';
          } else if (status === 429) {
            errorCode = 'RATE_LIMITED';
            message = 'TMDB rate limit exceeded.';
          }
          const err = new TmdbRequestError(
            status,
            errorCode,
            sanitizeErrorMessage(message),
            status === 429 || status >= 500
          );
          if (!err.retryable || attempt > maxRetries) {
            throw err;
          }
          lastError = err;
          const retryAfterRaw = res.headers?.get?.('retry-after');
          const retryAfterMs =
            retryAfterRaw && Number.isFinite(Number(retryAfterRaw))
              ? Math.min(5000, Math.max(0, Number(retryAfterRaw) * 1000))
              : computeBackoffMs(attempt - 1, { baseMs: retryBackoffBaseMs, maxMs: 5000 });
          await sleepWithSignal(retryAfterMs, externalSignal);
          continue;
        }

        return await res.json();
      } catch (err) {
        if (err instanceof TmdbConfigError) throw err;
        if (err?.name === 'AbortError' && externalSignal?.aborted && !timedOut) {
          throw err;
        }
        if (timedOut) {
          const timeoutErr = new TmdbRequestError(
            504,
            'ETIMEDOUT',
            `TMDB request timed out after ${timeoutMs}ms.`,
            true
          );
          lastError = timeoutErr;
          if (attempt > maxRetries) throw timeoutErr;
        } else if (err instanceof TmdbRequestError) {
          throw err;
        } else {
          const wrapped = new TmdbRequestError(
            0,
            err?.code ?? 'NETWORK_ERROR',
            sanitizeErrorMessage(err?.message ?? 'TMDB network error.'),
            isRetryableError(err) || err?.name === 'TypeError'
          );
          lastError = wrapped;
          if (!wrapped.retryable || attempt > maxRetries) throw wrapped;
        }

        await sleepWithSignal(
          computeBackoffMs(attempt - 1, { baseMs: retryBackoffBaseMs, maxMs: 5000 }),
          externalSignal
        );
      } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);
      }
    }

    throw lastError ?? new TmdbRequestError(0, 'UNKNOWN_ERROR', 'TMDB request failed.', false);
  }

  return {
    providerName: TMDB_PROVIDER_NAME,
    dataSource: 'provider',
    displayName: TMDB_DISPLAY_NAME,
    capabilities: {
      hasMetadata: true,
      hasShowtimes: false,
      hasBasePrice: false,
      hasConvenienceFee: false,
      hasTaxes: false,
      hasDeepLink: false,
    },
    ttlMinutes: 1440,
    attributionText: TMDB_ATTRIBUTION_TEXT,
    attributionUrl: TMDB_ATTRIBUTION_URL,

    isConfigured() {
      return getTmdbConfigStatus(env, {
        apiReadToken: token,
        commercialLicenseVerified: options.commercialLicenseVerified,
      });
    },

    async fetchMovieCatalog({ signal } = {}) {
      assertConfigured();
      const fetchedAt = nowFn().toISOString();
      const todayIst = getTodayIstDateKey(nowFn());

      // Validate credentials & load genre lookup first so 401/403 fails fast in 1 request,
      // then fetch catalog lists concurrently.
      const genrePayload = await requestJson('/genre/movie/list', { language: 'en-US' }, signal);

      const pageNums = Array.from({ length: maxPages }, (_, idx) => idx + 1);
      const [nowPlayingPages, upcomingPages] = await Promise.all([
        Promise.all(
          pageNums.map((page) => requestJson('/movie/now_playing', { region, language, page }, signal))
        ),
        Promise.all(
          pageNums.map((page) => requestJson('/movie/upcoming', { region, language, page }, signal))
        ),
      ]);

      const genreMap = new Map();
      if (Array.isArray(genrePayload?.genres)) {
        for (const g of genrePayload.genres) {
          if (Number.isInteger(g?.id) && typeof g?.name === 'string') {
            genreMap.set(g.id, g.name.trim());
          }
        }
      }

      const rawBatches = [
        ...nowPlayingPages.map((p) => ({
          items: Array.isArray(p?.results) ? p.results : [],
          hint: 'now_showing',
        })),
        ...upcomingPages.map((p) => ({
          items: Array.isArray(p?.results) ? p.results : [],
          hint: 'coming_soon',
        })),
      ];

      const deduped = new Map();
      const invalidRecords = [];
      let duplicatesSkipped = 0;

      for (const batch of rawBatches) {
        for (const rawMovie of batch.items) {
          try {
            let enrichedRaw = rawMovie;
            const candidateId = Number(rawMovie?.id);
            if (
              enrichDetails &&
              Number.isInteger(candidateId) &&
              candidateId > 0 &&
              !deduped.has(String(candidateId))
            ) {
              try {
                const detail = await requestJson(
                  `/movie/${candidateId}`,
                  { append_to_response: 'release_dates,credits', language },
                  signal
                );
                if (detail && typeof detail === 'object') {
                  enrichedRaw = { ...rawMovie, ...detail, id: candidateId };
                }
              } catch (detailErr) {
                // Re-throw credential/abort errors; for other detail errors keep verified list fields
                // with missing detail fields strictly null/empty (never fabricated).
                if (
                  detailErr instanceof TmdbConfigError ||
                  detailErr?.name === 'AbortError' ||
                  detailErr?.code === 'UNAUTHORIZED'
                ) {
                  throw detailErr;
                }
              }
            }

            const normalized = normalizeTmdbMovie(enrichedRaw, {
              genreMap,
              imageBaseUrl,
              fetchedAt,
              todayIst,
              releaseStatusHint: batch.hint,
            });
            if (deduped.has(normalized.externalId)) {
              duplicatesSkipped++;
              continue;
            }
            deduped.set(normalized.externalId, normalized);
          } catch (err) {
            if (
              err instanceof TmdbConfigError ||
              err?.name === 'AbortError' ||
              err?.code === 'UNAUTHORIZED'
            ) {
              throw err;
            }
            invalidRecords.push({
              externalId: rawMovie?.id !== undefined ? String(rawMovie.id) : null,
              reason: sanitizeErrorMessage(err.message),
            });
          }
        }
      }

      return {
        providerName: TMDB_PROVIDER_NAME,
        dataSource: 'provider',
        isDemo: false,
        fetchedAt,
        attributionText: TMDB_ATTRIBUTION_TEXT,
        attributionUrl: TMDB_ATTRIBUTION_URL,
        movies: [...deduped.values()],
        duplicatesSkipped,
        invalidRecords,
      };
    },
  };
}
