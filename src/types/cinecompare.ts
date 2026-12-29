import type { Coordinates } from '../utils/distance';

export type AvailabilityStatus =
  | 'available'
  | 'filling_fast'
  | 'limited'
  | 'sold_out'
  | 'unknown';

export type ScreenFormat =
  | '2D'
  | '3D'
  | 'IMAX'
  | '3D IMAX'
  | 'Dolby Atmos'
  | '4DX'
  | 'Laser'
  | 'Gold Class'
  | 'ScreenX'
  | 'Onyx'
  | 'ICE';

/** Exact verified Indian CBFC certification labels allowed verbatim without normalization. */
export type MovieCertification =
  | 'U'
  | 'UA'
  | 'U/A'
  | 'UA 7+'
  | 'UA 13+'
  | 'UA 16+'
  | 'A'
  | 'S';

export interface LocalityOption {
  name: string;
  coordinates: Coordinates;
}

export type PricingCompleteness = 'full' | 'base_only' | 'none';

export type ScheduleStatus = 'scheduled' | 'cancelled' | 'expired' | 'removed_from_feed';

export interface HonestPriceDetails {
  completeness: PricingCompleteness;
  currency: string;
  basePriceInr: number | null;
  convenienceFeeInr: number | null;
  taxesInr: number | null;
  finalPayableInr: number | null;
  feeSourceNote: string | null;
}

export type SourceType = 'demo' | 'partner' | 'external_provider';

export interface SourceMeta {
  isDemo: boolean;
  sourceType?: SourceType;
  providerName: string;
  fetchedAt: string;
  isStale: boolean;
  attributionText?: string | null;
  attributionUrl?: string | null;
  pricingCompleteness?: PricingCompleteness;
}

export interface City {
  id: string;
  name: string;
  state: string;
  coordinates: Coordinates;
  aliases?: string[];
  popularLocalities: string[];
  localities: LocalityOption[];
  cinemaCountLabel: string;
  sourceMeta?: SourceMeta;
}

export interface DetectedLocation {
  city: string;
  locality: string;
  state: string;
  country: string;
  coordinates: Coordinates;
  provider: string;
  matchedDemoCityId: string | null;
  matchedLocality: string | null;
  detectedAt: string;
}

export type ReleaseStatus = 'now_showing' | 'coming_soon';

export type MovieSortKey = 'featured' | 'rating_desc' | 'release_asc' | 'price_asc' | 'runtime_asc';

export interface MoviePosterTheme {
  from: string;
  via: string;
  to: string;
  glow: string;
  motif: 'rings' | 'horizon' | 'monolith' | 'waves' | 'lantern' | 'prism';
  editionLabel: string;
}

export interface MovieFilterState {
  query: string;
  language: string;
  genre: string;
  status: 'all' | ReleaseStatus;
  format: string;
  sortBy: MovieSortKey;
}

export interface Movie {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  synopsis: string;
  genres: string[];
  languages: string[];
  primaryLanguage: string;
  /** Nullable for upcoming releases or provider records missing verified ratings. */
  rating: number | null;
  /** Exact verified Indian CBFC label, or null when missing/unverified. */
  certification: MovieCertification | null;
  /** Runtime in minutes, or null when missing from provider metadata. */
  durationMinutes: number | null;
  releaseYear: number;
  releaseDate: string; // ISO YYYY-MM-DD
  releaseDateLabel: string;
  releaseStatus: ReleaseStatus;
  /** Demo city IDs where this title is currently playing (for Now Showing). */
  availableCityIds: string[];
  formats: ScreenFormat[];
  posterUrl: string | null;
  backdropUrl: string | null;
  posterTheme?: MoviePosterTheme;
  heroLayout?: 'widescreen' | 'spotlight';
  director: string;
  cast: string[];
  isFeatured: boolean;
  isTrending: boolean;
  startingPriceInr: number | null;
  /** Lowest final ticket total computed by the active adapter for the requested city. */
  lowestTotalInr?: number | null;
  /** City ID used to compute `lowestTotalInr`. */
  lowestTotalCityId?: string;
  /** True when `lowestTotalInr` came from the requested city (false if fallback to other cities). */
  lowestTotalInSelectedCity?: boolean;
  accentColor: string;
  isDemo: boolean;
  sourceMeta?: SourceMeta;
}

export interface Cinema {
  id: string;
  name: string;
  brand?: string;
  isBrandVerified?: boolean;
  address?: string;
  area: string;
  cityId: string;
  coordinates: Coordinates;
  distanceKm: number;
  distanceOriginLabel?: string;
  isInSelectedLocality?: boolean;
  formats: ScreenFormat[];
  amenities: string[];
  rating: number | null;
  baseFeeNote: string;
  startingTotalInr: number | null;
  avgConvenienceFeeInr: number | null;
  screenCount: number | null;
  officialBookingUrl?: string | null;
  isDemo: boolean;
  sourceMeta?: SourceMeta;
}

export type ShowtimePeriod = 'Morning' | 'Matinee' | 'Evening' | 'Night';

export interface ShowtimeSlot {
  id: string;
  time: string;
  period: ShowtimePeriod;
  format: ScreenFormat;
  screenLabel?: string;
  seatTier: 'Classic' | 'Prime' | 'Executive' | 'Recliner';
  basePriceInr: number | null;
  convenienceFeeInr: number | null;
  taxesInr: number | null;
  finalPayableInr: number | null;
  availability: AvailabilityStatus;
  seatsNote: string;
  providerName?: string;
  rawFormat?: string | null;
  bookingUrl?: string | null;
  pricingCompleteness?: PricingCompleteness;
  pricingDetails?: HonestPriceDetails;
  scheduleStatus?: ScheduleStatus;
}

export type CinemaSortKey = 'distance_asc' | 'name_asc';

export interface CinemaFilterState {
  query: string;
  movieId: string;
  language: string;
  dateKey: string;
  period: 'all' | ShowtimePeriod;
  maxDistanceKm: number | null;
  sortBy: CinemaSortKey;
}

export interface CinemaShowtimeEntry {
  key: string;
  movie: Movie;
  cinema: Cinema;
  cityId: string;
  cityName: string;
  dateKey: string;
  dateLabel: string;
  language: string;
  slot: ShowtimeSlot;
  sourceMeta?: SourceMeta;
}

export interface CinemaDiscoveryItem {
  cinema: Cinema;
  cityName: string;
  displayAddress: string;
  matchingMovies: Movie[];
  matchingShowtimeCount: number;
  lowestFinalPriceInr: number | null;
  directionsUrl: string | null;
}

export interface ShowtimeOffer {
  id: string;
  movieId: string;
  cinemaId: string;
  cityId: string;
  dateKey: string;
  language: string;
  cinemaName: string;
  cinemaArea: string;
  distanceKm: number;
  distanceOriginLabel?: string;
  isInSelectedLocality?: boolean;
  showtimes: ShowtimeSlot[];
  lowestFinalInr: number | null;
  providerName?: string;
  pricingCompleteness?: PricingCompleteness;
  isDemo: boolean;
  sourceMeta?: SourceMeta;
}

export interface SelectedComparisonItem {
  key: string; // `${offerId}:${slotId}`
  movieId: string;
  movieTitle: string;
  moviePosterUrl: string | null;
  movieSlug: string;
  language: string;
  cinemaId: string;
  cinemaName: string;
  cinemaArea: string;
  cityId: string;
  distanceKm: number;
  dateKey: string;
  slot: ShowtimeSlot;
  isDemo?: boolean;
  sourceMeta?: SourceMeta;
}

export interface DealHighlight {
  id: string;
  title: string;
  subtitle: string;
  tag: string;
  movieSlug: string;
  movieTitle: string;
  posterUrl: string;
  cinemaName: string;
  cityId: string;
  timeWindow: string;
  referenceTotalInr: number;
  basePriceInr: number;
  convenienceFeeInr: number;
  taxesInr: number;
  finalPayableInr: number;
  savingsInr: number;
  note: string;
  isDemo: boolean;
  sourceMeta?: SourceMeta;
}

export interface DateOption {
  key: string;
  dayLabel: string;
  dateNum: string;
  monthLabel: string;
}
