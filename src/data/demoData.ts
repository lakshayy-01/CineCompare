import type {
  AvailabilityStatus,
  Cinema,
  CinemaShowtimeEntry,
  City,
  DateOption,
  DealHighlight,
  Movie,
  ScreenFormat,
  ShowtimeOffer,
  ShowtimeSlot,
  SourceMeta,
} from '../types/cinecompare';
import { DEMO_CINEMAS, DEMO_CITIES } from './demoLocations';
import { DEMO_MOVIES } from './demoMovies';
import { haversineDistanceKm, type Coordinates } from '../utils/distance';
import { calculateDemoPricing } from '../utils/pricing';
import {
  buildUpcomingDateOptions,
  formatIsoDateLabel,
  getIstDayOfWeek,
  getTodayIstDateKey,
  isValidIsoDateKey,
} from '../utils/dates';
import { getNowShowingInCity } from '../utils/movieDiscovery';

export { DEMO_CINEMAS, DEMO_CITIES, DEMO_MOVIES };

export const DEMO_PROVIDER_NAME = 'CineCompare Illustrative Demo Dataset';

export const DEMO_DISCLAIMER =
  'Illustrative demo data only — prices, fees, showtimes, and availability labels are simulated samples. No live cinema APIs or real booking/payment flows are connected.';

export function createDemoSourceMeta(): SourceMeta {
  return {
    isDemo: true,
    providerName: DEMO_PROVIDER_NAME,
    fetchedAt: new Date().toISOString(),
    isStale: false,
  };
}

export function getDemoDates(): DateOption[] {
  return buildUpcomingDateOptions(6);
}

export function getDemoCitiesWithMeta(): City[] {
  const sourceMeta = createDemoSourceMeta();
  return DEMO_CITIES.map((city) => ({
    ...city,
    sourceMeta,
  }));
}

/**
 * Internal helper resolving distances and locality metadata without computing
 * starting totals (prevents recursion with generateCityShowtimesMap).
 */
function resolveBaseCinemasForLocation(params: {
  cityId: string;
  locality?: string;
  coordinates?: Coordinates;
  originLabel?: string;
}): Cinema[] {
  const { cityId, locality, coordinates, originLabel } = params;
  const city = DEMO_CITIES.find((c) => c.id === cityId) ?? DEMO_CITIES[0];
  const hasSpecificLocality = Boolean(locality && locality !== 'All areas');
  const localityObj = hasSpecificLocality
    ? city.localities.find((l) => l.name.toLowerCase() === locality!.toLowerCase())
    : undefined;

  const originCoords = coordinates ?? localityObj?.coordinates ?? city.coordinates;
  const label =
    originLabel ??
    (localityObj ? localityObj.name : `${city.name} center`);

  return DEMO_CINEMAS.filter((c) => c.cityId === cityId)
    .map((cinema) => {
      const distanceKm = haversineDistanceKm(originCoords, cinema.coordinates);
      const isInSelectedLocality = hasSpecificLocality
        ? cinema.area.toLowerCase() === locality!.toLowerCase()
        : false;
      return {
        ...cinema,
        distanceKm,
        distanceOriginLabel: label,
        isInSelectedLocality,
      };
    })
    .sort((a, b) => {
      if (hasSpecificLocality && a.isInSelectedLocality !== b.isInSelectedLocality) {
        return a.isInSelectedLocality ? -1 : 1;
      }
      return a.distanceKm - b.distanceKm;
    });
}

/**
 * Resolves demo cinemas for a city with dynamically calculated Haversine distances
 * AND exact `startingTotalInr` derived from the lowest `finalPayableInr` across
 * that cinema's available demo showtimes.
 */
export function resolveCinemasForLocation(params: {
  cityId: string;
  locality?: string;
  coordinates?: Coordinates;
  originLabel?: string;
}): Cinema[] {
  const baseCinemas = resolveBaseCinemasForLocation(params);
  const sourceMeta = createDemoSourceMeta();
  const showtimeMap = generateCityShowtimesMap({
    cityId: params.cityId,
    dateKey: getTodayIstDateKey(),
    locality: params.locality,
    coordinates: params.coordinates,
    originLabel: params.originLabel,
  });

  return baseCinemas.map((cinema) => {
    const entries = showtimeMap[cinema.id] ?? [];
    const totals = entries
      .map((e) => e.slot.finalPayableInr)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const lowestFinal = totals.length > 0 ? Math.min(...totals) : cinema.startingTotalInr;
    return {
      ...cinema,
      startingTotalInr: lowestFinal,
      sourceMeta,
    };
  });
}

// Deterministic hash so demo prices stay stable and honest across re-renders
function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const SLOT_TEMPLATES: Array<{
  time: string;
  period: ShowtimeSlot['period'];
  multiplier: number;
  seatTier: ShowtimeSlot['seatTier'];
}> = [
  { time: '10:15 AM', period: 'Morning', multiplier: 0.85, seatTier: 'Classic' },
  { time: '01:30 PM', period: 'Matinee', multiplier: 0.95, seatTier: 'Prime' },
  { time: '04:45 PM', period: 'Evening', multiplier: 1.12, seatTier: 'Executive' },
  { time: '07:45 PM', period: 'Evening', multiplier: 1.28, seatTier: 'Prime' },
  { time: '10:30 PM', period: 'Night', multiplier: 1.08, seatTier: 'Executive' },
];

export function generateDemoOffers(params: {
  movie: Movie;
  cityId: string;
  dateKey: string;
  language?: string;
  locality?: string;
  coordinates?: Coordinates;
  originLabel?: string;
}): ShowtimeOffer[] {
  const { movie, cityId, dateKey, language, locality, coordinates, originLabel } = params;
  if (!isValidIsoDateKey(dateKey)) {
    return [];
  }
  const activeLanguage = language && movie.languages.includes(language)
    ? language
    : movie.primaryLanguage;

  const sourceMeta = createDemoSourceMeta();
  const cinemas = resolveBaseCinemasForLocation({
    cityId,
    locality,
    coordinates,
    originLabel,
  });
  const dayOfWeek = getIstDayOfWeek(dateKey);
  const dateFactor =
    dayOfWeek === 5 || dayOfWeek === 6 || dayOfWeek === 0
      ? 1.12
      : dayOfWeek === 4
        ? 1.04
        : 1.0;

  return cinemas.map((cinema, idx) => {
    const commonFormats = cinema.formats.filter((f) => movie.formats.includes(f));
    const availableFormats: ScreenFormat[] =
      commonFormats.length > 0 ? commonFormats : [cinema.formats[0] ?? '2D'];

    const showtimes: ShowtimeSlot[] = SLOT_TEMPLATES.map((tpl, slotIdx) => {
      const format = availableFormats[(idx + slotIdx) % availableFormats.length];
      const seed = stableHash(`${movie.id}-${cinema.id}-${dateKey}-${activeLanguage}-${tpl.time}`);
      const formatBonus =
        format === 'IMAX'
          ? 120
          : format === '4DX'
            ? 140
            : format === 'Gold Class'
              ? 180
              : format === 'Dolby Atmos'
                ? 45
                : format === 'Laser'
                  ? 25
                  : 0;

      const rawBase = ((movie.startingPriceInr ?? 180) + formatBonus) * tpl.multiplier * dateFactor;
      const baseVariance = (seed % 5) * 10 - 10;
      const basePriceInr = Math.max(130, Math.round((rawBase + baseVariance) / 5) * 5);

      const feeVariance = tpl.period === 'Morning' ? -6 : tpl.period === 'Evening' ? 6 : 0;
      const convenienceFeeInr = Math.max(
        10,
        Math.round((cinema.avgConvenienceFeeInr ?? 20) + feeVariance + (seed % 7) - 3)
      );
      const pricing = calculateDemoPricing(basePriceInr, convenienceFeeInr);
      const screenNumber = (seed % Math.max(1, cinema.screenCount ?? 1)) + 1;

      let availability: AvailabilityStatus = 'available';
      let seatsNote = 'Sample: Plenty open';
      const availRoll = seed % 10;
      if (tpl.period === 'Evening' && availRoll >= 7) {
        availability = 'limited';
        seatsNote = 'Sample: Few left';
      } else if (availRoll >= 4) {
        availability = 'filling_fast';
        seatsNote = 'Sample: Moderate demand';
      }

      return {
        id: `${cinema.id}-${dateKey}-${slotIdx}`,
        time: tpl.time,
        period: tpl.period,
        format,
        screenLabel: `Screen ${screenNumber} (Demo)`,
        seatTier: format === 'Gold Class' ? 'Recliner' : tpl.seatTier,
        basePriceInr: pricing.basePriceInr,
        convenienceFeeInr: pricing.convenienceFeeInr,
        taxesInr: pricing.taxesInr,
        finalPayableInr: pricing.finalPayableInr,
        availability,
        seatsNote,
      };
    });

    const lowestFinalInr = Math.min(
      ...showtimes
        .map((s) => s.finalPayableInr)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    );

    return {
      id: `${movie.id}-${cinema.id}-${dateKey}-${activeLanguage}`,
      movieId: movie.id,
      cinemaId: cinema.id,
      cityId,
      dateKey,
      language: activeLanguage,
      cinemaName: cinema.name,
      cinemaArea: cinema.area,
      distanceKm: cinema.distanceKm,
      distanceOriginLabel: cinema.distanceOriginLabel,
      isInSelectedLocality: cinema.isInSelectedLocality,
      showtimes,
      lowestFinalInr,
      isDemo: true,
      sourceMeta,
    };
  });
}

export function generateCityShowtimesMap(params: {
  cityId: string;
  dateKey: string;
  locality?: string;
  coordinates?: Coordinates;
  originLabel?: string;
}): Record<string, CinemaShowtimeEntry[]> {
  const { cityId, dateKey, locality, coordinates, originLabel } = params;
  if (!isValidIsoDateKey(dateKey)) {
    return {};
  }
  const city = DEMO_CITIES.find((c) => c.id === cityId) ?? DEMO_CITIES[0];
  const dateLabel = formatIsoDateLabel(dateKey);
  const sourceMeta = createDemoSourceMeta();
  const cinemas = resolveBaseCinemasForLocation({ cityId, locality, coordinates, originLabel });
  const cityMovies = getNowShowingInCity(DEMO_MOVIES, cityId);

  const map: Record<string, CinemaShowtimeEntry[]> = {};
  for (const cinema of cinemas) {
    map[cinema.id] = [];
  }

  // Deterministic assignment so every movie generates demo showtimes across ALL
  // of its supported languages (not just primaryLanguage)
  for (const movie of cityMovies) {
    const languagesToGenerate =
      movie.languages.length > 0 ? movie.languages : [movie.primaryLanguage];

    for (const lang of languagesToGenerate) {
      const isPrimary = lang === movie.primaryLanguage;
      const offers = generateDemoOffers({
        movie,
        cityId,
        dateKey,
        language: lang,
        locality,
        coordinates,
        originLabel,
      });

      offers.forEach((offer) => {
        const cinema = cinemas.find((c) => c.id === offer.cinemaId);
        if (!cinema) return;
        const movieHash = stableHash(`${cinema.id}-${movie.id}-${dateKey}`);
        // Keep flagship movies widely available; non-featured movies in ~75% of cinemas
        if (!movie.isFeatured && movieHash % 4 === 0) return;

        const langHash = stableHash(`${cinema.id}-${movie.id}-${dateKey}-${lang}`);
        const selectedSlots = isPrimary
          ? offer.showtimes.filter((_, slotIdx) => {
              if (movie.isFeatured) return slotIdx !== ((movieHash + 1) % offer.showtimes.length);
              return (movieHash + slotIdx) % 2 === 0;
            })
          : offer.showtimes.filter((_, slotIdx) => slotIdx === langHash % offer.showtimes.length);

        const finalSlots = selectedSlots.length > 0 ? selectedSlots : offer.showtimes.slice(0, 1);

        for (const slot of finalSlots) {
          map[cinema.id].push({
            key: `${offer.id}:${slot.id}`,
            movie,
            cinema,
            cityId,
            cityName: city.name,
            dateKey,
            dateLabel,
            language: offer.language,
            slot,
            sourceMeta,
          });
        }
      });
    }
  }

  return map;
}

/**
 * Returns the exact lowest demo ticket breakdown for a movie across its
 * supported languages and available cinemas in the given city (or across its
 * available demo cities when not playing in `cityId`).
 */
export function getMovieLowestDemoTotal(
  movie: Movie,
  cityId: string,
  dateKey: string = getTodayIstDateKey()
): { lowestFinalInr: number; lowestBaseInr: number; inSelectedCity: boolean } | null {
  if (movie.releaseStatus !== 'now_showing') return null;
  if (!isValidIsoDateKey(dateKey)) return null;
  const inSelectedCity = movie.availableCityIds.includes(cityId);
  const targetCityIds = inSelectedCity ? [cityId] : movie.availableCityIds;
  if (targetCityIds.length === 0) return null;

  let lowestFinalInr = Infinity;
  let lowestBaseInr = Infinity;

  for (const cid of targetCityIds) {
    const languages = movie.languages.length > 0 ? movie.languages : [movie.primaryLanguage];
    for (const lang of languages) {
      const offers = generateDemoOffers({ movie, cityId: cid, dateKey, language: lang });
      for (const offer of offers) {
        for (const slot of offer.showtimes) {
          if (slot.finalPayableInr !== null && slot.finalPayableInr < lowestFinalInr) {
            lowestFinalInr = slot.finalPayableInr;
          }
          if (slot.basePriceInr !== null && slot.basePriceInr < lowestBaseInr) {
            lowestBaseInr = slot.basePriceInr;
          }
        }
      }
    }
  }

  if (!Number.isFinite(lowestFinalInr)) return null;
  return { lowestFinalInr, lowestBaseInr, inSelectedCity };
}

/**
 * Enriches a demo movie with `sourceMeta` and adapter-computed lowest final
 * demo total so UI cards never bypass the adapter layer.
 */
export function enrichDemoMovie(
  movie: Movie,
  options?: { cityId?: string; dateKey?: string; sourceMeta?: SourceMeta }
): Movie {
  const sourceMeta = options?.sourceMeta ?? createDemoSourceMeta();
  const cityId = options?.cityId;
  const dateKey = options?.dateKey ?? getTodayIstDateKey();

  if (!cityId) {
    return {
      ...movie,
      sourceMeta,
    };
  }

  const lowest = getMovieLowestDemoTotal(movie, cityId, dateKey);
  return {
    ...movie,
    lowestTotalInr: lowest ? lowest.lowestFinalInr : null,
    lowestTotalCityId: cityId,
    lowestTotalInSelectedCity: lowest ? lowest.inSelectedCity : undefined,
    sourceMeta,
  };
}

export function resolveCinemaById(
  cinemaId: string,
  origin?: { coordinates?: Coordinates; originLabel?: string }
): Cinema | undefined {
  const base = DEMO_CINEMAS.find((c) => c.id === cinemaId);
  if (!base) return undefined;
  const resolvedList = resolveCinemasForLocation({
    cityId: base.cityId,
    coordinates: origin?.coordinates,
    originLabel: origin?.originLabel,
  });
  return resolvedList.find((c) => c.id === cinemaId);
}

export function buildDealsForCity(cityId: string, locality?: string): DealHighlight[] {
  const sourceMeta = createDemoSourceMeta();
  const cinemas = resolveCinemasForLocation({ cityId, locality });
  const lowFeeCinema = [...cinemas].sort(
    (a, b) =>
      (a.avgConvenienceFeeInr ?? Number.MAX_SAFE_INTEGER) -
      (b.avgConvenienceFeeInr ?? Number.MAX_SAFE_INTEGER)
  )[0];
  const premiumCinema = cinemas.find((c) => c.formats.includes('IMAX')) ?? cinemas[0];
  const secondCinema = cinemas[1] ?? cinemas[0];

  const morningPricing = calculateDemoPricing(
    185,
    Math.max(10, (lowFeeCinema.avgConvenienceFeeInr ?? 14) - 4)
  );
  const atmosPricing = calculateDemoPricing(225, secondCinema.avgConvenienceFeeInr ?? 20);
  const imaxPricing = calculateDemoPricing(345, premiumCinema.avgConvenienceFeeInr ?? 30);

  return [
    {
      id: `deal-morning-${cityId}`,
      title: 'Morning Value Comparison',
      subtitle: `10:15 AM illustrative slot vs. peak 7:45 PM pricing at ${lowFeeCinema.name}`,
      tag: 'Low Fee Tier',
      movieSlug: 'deccan-eclipse',
      movieTitle: 'Deccan Eclipse',
      posterUrl: '/images/poster-deccan-eclipse.jpg',
      cinemaName: lowFeeCinema.name,
      cityId,
      timeWindow: '10:15 AM · Classic',
      referenceTotalInr: 368,
      basePriceInr: morningPricing.basePriceInr,
      convenienceFeeInr: morningPricing.convenienceFeeInr,
      taxesInr: morningPricing.taxesInr,
      finalPayableInr: morningPricing.finalPayableInr,
      savingsInr: Math.max(0, 368 - morningPricing.finalPayableInr),
      note: 'Illustrative demo comparison showing how off-peak slots reduce final payable cost.',
      isDemo: true,
      sourceMeta,
    },
    {
      id: `deal-atmos-${cityId}`,
      title: 'Dolby Atmos Fee Gap',
      subtitle: `Lower convenience fee example across demo venues for Kaveri Gold`,
      tag: 'Smart Total',
      movieSlug: 'kaveri-gold',
      movieTitle: 'Kaveri Gold',
      posterUrl: '/images/poster-kaveri-gold.jpg',
      cinemaName: secondCinema.name,
      cityId,
      timeWindow: '01:30 PM · Prime',
      referenceTotalInr: 338,
      basePriceInr: atmosPricing.basePriceInr,
      convenienceFeeInr: atmosPricing.convenienceFeeInr,
      taxesInr: atmosPricing.taxesInr,
      finalPayableInr: atmosPricing.finalPayableInr,
      savingsInr: Math.max(0, 338 - atmosPricing.finalPayableInr),
      note: 'Base ticket prices look similar — CineCompare highlights the fee & tax difference in total.',
      isDemo: true,
      sourceMeta,
    },
    {
      id: `deal-imax-${cityId}`,
      title: 'IMAX Matinee Advantage',
      subtitle: `Afternoon IMAX format comparison before evening surge pricing`,
      tag: 'Matinee Pick',
      movieSlug: 'solaris-nine',
      movieTitle: 'Solaris Nine',
      posterUrl: '/images/poster-solaris-nine.jpg',
      cinemaName: premiumCinema.name,
      cityId,
      timeWindow: '01:30 PM · IMAX',
      referenceTotalInr: 495,
      basePriceInr: imaxPricing.basePriceInr,
      convenienceFeeInr: imaxPricing.convenienceFeeInr,
      taxesInr: imaxPricing.taxesInr,
      finalPayableInr: imaxPricing.finalPayableInr,
      savingsInr: Math.max(0, 495 - imaxPricing.finalPayableInr),
      note: 'Sample illustration comparing matinee vs. prime-evening IMAX showtimes.',
      isDemo: true,
      sourceMeta,
    },
  ];
}
