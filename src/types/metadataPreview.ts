import type { SourceMeta } from './cinecompare';

/**
 * Movie metadata returned by GET /api/preview/tmdb/movies.
 * Strictly metadata only — never contains cinema showtimes, ticket prices,
 * convenience fees, taxes, seat availability, or booking fields.
 */
export interface MetadataPreviewMovie {
  externalId: string;
  movieKey: string;
  slug: string;
  title: string;
  tagline: string;
  overview: string;
  releaseDate: string;
  releaseStatus: 'now_showing' | 'coming_soon';
  genres: string[];
  originalLanguage: string | null;
  primaryLanguage: string | null;
  languages: string[];
  posterPath: string | null;
  backdropPath: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  rating: number | null;
  durationMinutes: number | null;
  /** Exact verified Indian CBFC label verbatim from the provider, or null. */
  certification: string | null;
  director: string;
  cast: string[];
  dataSource: 'provider';
  isDemo: false;
  providerName: string;
  sourceMeta?: SourceMeta;
}

export interface MetadataPreviewInvalidRecord {
  externalId: string | null;
  reason: string;
}

export interface MetadataPreviewCacheInfo {
  hit: boolean;
  ttlMs: number;
  isStale: boolean;
}

export interface MetadataPreviewResponse {
  providerName: string;
  dataSource: 'provider';
  isDemo: false;
  fetchedAt: string;
  attributionText: string;
  attributionUrl: string;
  movies: MetadataPreviewMovie[];
  duplicatesSkipped: number;
  invalidRecords: MetadataPreviewInvalidRecord[];
  sourceMeta: SourceMeta;
  cache: MetadataPreviewCacheInfo;
}

export interface MetadataPreviewErrorBody {
  error?: string;
  message?: string;
  isDemo?: boolean;
  isStale?: boolean;
  fetchedAt?: string | null;
  timestamp?: string;
}
