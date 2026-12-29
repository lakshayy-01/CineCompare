import type {
  AvailabilityStatus,
  PricingCompleteness,
  ScreenFormat,
  ShowtimePeriod,
} from './cinecompare';

export type PartnerSubmissionType = 'cinema_profile' | 'showtime_upsert';
export type PartnerSubmissionStatus = 'pending' | 'approved' | 'rejected';

export interface PartnerPricingPayload {
  pricingCompleteness: PricingCompleteness;
  currency: string;
  basePricePaise: number | null;
  convenienceFeePaise: number | null;
  taxPaise: number | null;
  finalPayablePaise: number | null;
  feeSourceNote?: string | null;
}

export interface PartnerCinemaProfilePayload {
  name: string;
  brand: string | null;
  area: string;
  address: string | null;
  formats: ScreenFormat[];
  amenities: string[];
  screenCount: number | null;
  baseFeeNote: string;
  officialBookingUrl: string | null;
}

export interface PartnerShowtimePayload {
  movieId: string;
  movieTitle?: string | null;
  showDate: string; // YYYY-MM-DD
  displayTime: string; // e.g. "07:30 PM" or "19:30"
  period?: ShowtimePeriod;
  language: string;
  format: string;
  rawFormat?: string | null;
  screenLabel: string | null;
  seatTier: 'Classic' | 'Prime' | 'Executive' | 'Recliner';
  availability: AvailabilityStatus;
  seatsNote: string;
  bookingUrl: string | null;
  scheduleStatus: 'scheduled' | 'cancelled';
  pricing: PartnerPricingPayload;
  feeSourceNote?: string | null;
}

export interface PartnerAssignedCinema {
  id: string;
  cinemaKey: string;
  cityId: string;
  cityKey: string;
  cityName: string;
  name: string;
  brand: string | null;
  area: string;
  address: string | null;
  formats: ScreenFormat[];
  amenities: string[];
  screenCount: number | null;
  baseFeeNote: string;
  officialBookingUrl: string | null;
  sourceType: 'demo' | 'partner' | 'external_provider';
  providerName: string;
  isActive: boolean;
  pendingSubmissionsCount?: number;
  updatedAt: string | null;
}

export interface PartnerMovieOption {
  id: string;
  movieKey: string;
  slug: string;
  title: string;
  primaryLanguage: string;
  languages: string[];
  formats: string[];
  releaseDate: string;
  releaseStatus: string;
}

export interface PartnerApprovedShowtime extends PartnerShowtimePayload {
  slotKey: string;
  startsAt: string | null;
  sourceType: string;
  providerName: string | null;
  fetchedAt: string | null;
}

export interface PartnerSubmission {
  id: string;
  cinemaId: string;
  cinemaName: string | null;
  cityId: string;
  cityName: string | null;
  area: string | null;
  submissionType: PartnerSubmissionType;
  targetSlotKey: string | null;
  proposedPayload: Record<string, unknown>;
  previousSnapshot: Record<string, unknown> | null;
  currentApproved: Record<string, unknown> | null;
  status: PartnerSubmissionStatus;
  partnerNote: string | null;
  reviewNote: string | null;
  submittedByUserId: string;
  submittedByEmail: string | null;
  submittedByName: string | null;
  reviewedByUserId: string | null;
  reviewedByEmail: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  publishedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  sourceType: 'partner';
  providerName: string;
  isDemo: false;
}

export interface PartnerWorkspaceResponse {
  cinema: PartnerAssignedCinema;
  approvedShowtimes: PartnerApprovedShowtime[];
  availableMovies: PartnerMovieOption[];
  submissions: PartnerSubmission[];
  sourceType: 'partner';
  providerName: string;
  isDemo: false;
}

export interface AdminPartnerAssignment {
  cinemaId: string;
  cinemaKey: string;
  cinemaName: string;
  area: string;
  cityName: string;
  isActive: boolean;
}

export interface AdminPartnerAccount {
  id: string;
  email: string;
  displayName: string;
  role: 'cinema_partner';
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string | null;
  assignments: AdminPartnerAssignment[];
}

export interface AdminProviderCinemaOption {
  id: string;
  cinemaKey: string;
  cityId: string;
  cityKey: string;
  cityName: string;
  name: string;
  area: string;
  sourceType: 'demo' | 'partner' | 'external_provider';
  providerName: string;
  isActive: boolean;
}
