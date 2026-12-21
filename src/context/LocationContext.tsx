import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { activeAdapter } from '../services/adapterFactory';
import { isAbortError } from '../services/cinemaAdapter';
import { activeGeocodingService } from '../services/geocodingService';
import type { City, DetectedLocation } from '../types/cinecompare';
import type { Coordinates } from '../utils/distance';

const STORAGE_KEY = 'cinecompare.location.v2';
const DEFAULT_CITY_ID = 'mumbai';

export type GeolocationStatus = 'idle' | 'locating' | 'geocoding' | 'success' | 'error';

export type GeolocationErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'geocode_failed';

export interface GeolocationErrorState {
  code: GeolocationErrorCode;
  title: string;
  message: string;
}

interface PersistedLocationState {
  cityId: string;
  locality: string;
  hasExplicitSelection: boolean;
  detectedLocation: DetectedLocation | null;
}

interface LocationContextValue {
  cities: City[];
  citiesLoading: boolean;
  citiesError: string | null;
  reloadCities: () => void;
  /** Currently active preview city (separate from raw detected GPS location). */
  selectedCity: City;
  /** Selected locality within the active preview city, or 'All areas'. */
  selectedLocality: string;
  /** True once user manually chooses a city/area or confirms a detected match. */
  hasExplicitSelection: boolean;
  /** Actual location returned by browser GPS + reverse geocoding, kept separate from preview city. */
  detectedLocation: DetectedLocation | null;
  /** True when user is previewing a different city than their detected GPS location. */
  isPreviewingDifferentCity: boolean;
  /** True when GPS resolved to a city outside the supported cities. */
  isDetectedCityUnsupported: boolean;
  /** Formatted label for compact UI badges (Navbar, Hero). */
  displayLocationLabel: string;
  /** Single source of truth for cinema distance origin across pages. */
  activeDistanceOrigin: {
    coordinates: Coordinates | undefined;
    originLabel: string;
  };
  geoStatus: GeolocationStatus;
  geoError: GeolocationErrorState | null;
  setCityId: (cityId: string) => void;
  setLocality: (locality: string) => void;
  selectCityAndLocality: (cityId: string, locality?: string) => void;
  requestCurrentLocation: () => Promise<void>;
  clearDetectedLocation: () => void;
  clearGeoError: () => void;
  resetLocation: () => void;
  isLocationModalOpen: boolean;
  openLocationModal: () => void;
  closeLocationModal: () => void;
}

const LocationContext = createContext<LocationContextValue | undefined>(undefined);

function formatCityIdFallbackLabel(cityId: string): string {
  const cleaned = cityId.trim();
  if (!cleaned) return 'Select city';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function buildPlaceholderCity(cityId: string, statusLabel: string): City {
  return {
    id: cityId || DEFAULT_CITY_ID,
    name: formatCityIdFallbackLabel(cityId || DEFAULT_CITY_ID),
    state: '',
    coordinates: { lat: Number.NaN, lng: Number.NaN },
    popularLocalities: [],
    localities: [],
    cinemaCountLabel: statusLabel,
  };
}

function loadRawPersistedState(): PersistedLocationState {
  const fallback: PersistedLocationState = {
    cityId: DEFAULT_CITY_ID,
    locality: 'All areas',
    hasExplicitSelection: false,
    detectedLocation: null,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedLocationState>;
    const cityId =
      typeof parsed.cityId === 'string' && parsed.cityId.trim().length > 0
        ? parsed.cityId.trim()
        : DEFAULT_CITY_ID;
    const locality =
      typeof parsed.locality === 'string' && parsed.locality.trim().length > 0
        ? parsed.locality.trim()
        : 'All areas';
    return {
      cityId,
      locality,
      hasExplicitSelection: Boolean(parsed.hasExplicitSelection),
      detectedLocation: parsed.detectedLocation ?? null,
    };
  } catch {
    return fallback;
  }
}

function matchSupportedCity(
  cities: City[],
  cityName: string,
  localityName: string
): {
  matchedDemoCityId: string | null;
  matchedLocality: string | null;
} {
  if (cities.length === 0) {
    return { matchedDemoCityId: null, matchedLocality: null };
  }

  const normalizedCity = cityName.trim().toLowerCase();
  const normalizedLocality = localityName.trim().toLowerCase();

  const matchByNameOrAlias = (candidate: string) =>
    cities.find((c) => {
      const name = c.name.toLowerCase();
      if (candidate === name) return true;
      if (c.aliases?.some((alias) => candidate === alias.toLowerCase())) return true;
      return false;
    });

  let city = matchByNameOrAlias(normalizedCity);
  if (!city && normalizedLocality) {
    city = matchByNameOrAlias(normalizedLocality);
  }
  if (!city) {
    return { matchedDemoCityId: null, matchedLocality: null };
  }

  const matchedLocalityObj = city.popularLocalities.find((area) => {
    const a = area.toLowerCase();
    return (
      (normalizedLocality && (normalizedLocality.includes(a) || a.includes(normalizedLocality))) ||
      (normalizedCity && normalizedCity !== city.name.toLowerCase() && normalizedCity.includes(a))
    );
  });

  return {
    matchedDemoCityId: city.id,
    matchedLocality: matchedLocalityObj ?? null,
  };
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<PersistedLocationState | null>(null);
  if (!initialRef.current) {
    initialRef.current = loadRawPersistedState();
  }

  const [cities, setCities] = useState<City[]>([]);
  const [citiesLoading, setCitiesLoading] = useState<boolean>(true);
  const [citiesError, setCitiesError] = useState<string | null>(null);
  const [citiesReloadTick, setCitiesReloadTick] = useState<number>(0);

  const [cityId, setCityIdState] = useState<string>(initialRef.current.cityId);
  const [selectedLocality, setSelectedLocalityState] = useState<string>(
    initialRef.current.locality
  );
  const [hasExplicitSelection, setHasExplicitSelection] = useState<boolean>(
    initialRef.current.hasExplicitSelection
  );
  const [detectedLocation, setDetectedLocation] = useState<DetectedLocation | null>(
    initialRef.current.detectedLocation
  );
  const [geoStatus, setGeoStatus] = useState<GeolocationStatus>('idle');
  const [geoError, setGeoError] = useState<GeolocationErrorState | null>(null);
  const [isLocationModalOpen, setIsLocationModalOpen] = useState<boolean>(false);

  const geocodeAbortRef = useRef<AbortController | null>(null);
  const citiesRef = useRef<City[]>([]);
  citiesRef.current = cities;

  // Load cities exclusively through the active adapter (never imports demoData directly)
  useEffect(() => {
    const controller = new AbortController();
    setCitiesLoading(true);
    setCitiesError(null);

    activeAdapter
      .getCities({ signal: controller.signal })
      .then((fetchedCities) => {
        if (controller.signal.aborted) return;
        setCities(fetchedCities);
        setCitiesLoading(false);

        if (fetchedCities.length > 0) {
          setCityIdState((prevCityId) => {
            const found =
              fetchedCities.find((c) => c.id === prevCityId) ??
              fetchedCities.find((c) => c.id === DEFAULT_CITY_ID) ??
              fetchedCities[0];
            if (found.id !== prevCityId) {
              setSelectedLocalityState('All areas');
            } else {
              setSelectedLocalityState((prevLoc) =>
                prevLoc === 'All areas' || found.popularLocalities.includes(prevLoc)
                  ? prevLoc
                  : 'All areas'
              );
            }
            return found.id;
          });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setCities([]);
        setCitiesError(
          err instanceof Error ? err.message : 'Unable to load supported cities from adapter.'
        );
        setCitiesLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [citiesReloadTick]);

  const reloadCities = useCallback(() => {
    setCitiesReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    try {
      const payload: PersistedLocationState = {
        cityId,
        locality: selectedLocality,
        hasExplicitSelection,
        detectedLocation,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or privacy-mode errors gracefully
    }
  }, [cityId, selectedLocality, hasExplicitSelection, detectedLocation]);

  useEffect(() => {
    return () => {
      geocodeAbortRef.current?.abort();
    };
  }, []);

  const selectedCity = useMemo<City>(() => {
    if (cities.length === 0) {
      return buildPlaceholderCity(
        cityId,
        citiesError ? 'City list unavailable' : 'Loading cities...'
      );
    }
    return cities.find((c) => c.id === cityId) ?? cities[0];
  }, [cities, cityId, citiesError]);

  const setCityId = useCallback((nextId: string) => {
    setCityIdState(nextId);
    setSelectedLocalityState('All areas');
    setHasExplicitSelection(true);
    setGeoError(null);
  }, []);

  const setLocality = useCallback((locality: string) => {
    setSelectedLocalityState(locality);
    setHasExplicitSelection(true);
  }, []);

  const selectCityAndLocality = useCallback((nextCityId: string, locality = 'All areas') => {
    const cityObj = citiesRef.current.find((c) => c.id === nextCityId);
    if (!cityObj) return;
    setCityIdState(nextCityId);
    const validLoc =
      locality === 'All areas' || cityObj.popularLocalities.includes(locality)
        ? locality
        : 'All areas';
    setSelectedLocalityState(validLoc);
    setHasExplicitSelection(true);
    setGeoError(null);
  }, []);

  const clearGeoError = useCallback(() => {
    setGeoError(null);
    if (geoStatus === 'error') setGeoStatus('idle');
  }, [geoStatus]);

  const clearDetectedLocation = useCallback(() => {
    geocodeAbortRef.current?.abort();
    setDetectedLocation(null);
    setGeoStatus('idle');
    setGeoError(null);
  }, []);

  const resetLocation = useCallback(() => {
    geocodeAbortRef.current?.abort();
    const list = citiesRef.current;
    const defaultCity =
      list.find((c) => c.id === DEFAULT_CITY_ID)?.id ?? list[0]?.id ?? DEFAULT_CITY_ID;
    setCityIdState(defaultCity);
    setSelectedLocalityState('All areas');
    setHasExplicitSelection(false);
    setDetectedLocation(null);
    setGeoStatus('idle');
    setGeoError(null);
  }, []);

  const requestCurrentLocation = useCallback(async () => {
    geocodeAbortRef.current?.abort();
    setGeoError(null);

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGeoStatus('error');
      setGeoError({
        code: 'unsupported',
        title: 'Location not supported',
        message:
          'Your browser does not support geolocation. Please search and select a city manually below.',
      });
      return;
    }

    setGeoStatus('locating');

    let coords: Coordinates;
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          timeout: 10000,
          maximumAge: 60000,
        });
      });
      coords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };
    } catch (err) {
      const geoErr = err as GeolocationPositionError;
      setGeoStatus('error');
      if (geoErr?.code === 1) {
        setGeoError({
          code: 'permission_denied',
          title: 'Location permission denied',
          message:
            'Browser location access was blocked. Allow permission in your browser settings or pick a city manually below.',
        });
      } else if (geoErr?.code === 3) {
        setGeoError({
          code: 'timeout',
          title: 'Location request timed out',
          message:
            'We could not retrieve your GPS coordinates in time. Please try again or select a city manually.',
        });
      } else {
        setGeoError({
          code: 'position_unavailable',
          title: 'Current location unavailable',
          message:
            'Your device could not determine your current position right now. Choose a city manually below.',
        });
      }
      return;
    }

    setGeoStatus('geocoding');
    const controller = new AbortController();
    geocodeAbortRef.current = controller;

    try {
      const place = await activeGeocodingService.reverseGeocode(coords, controller.signal);
      if (controller.signal.aborted) return;

      const { matchedDemoCityId, matchedLocality } = matchSupportedCity(
        citiesRef.current,
        place.city,
        place.locality
      );

      const nextDetected: DetectedLocation = {
        city: place.city,
        locality: place.locality,
        state: place.state,
        country: place.country,
        coordinates: coords,
        provider: place.provider,
        matchedDemoCityId,
        matchedLocality,
        detectedAt: new Date().toISOString(),
      };

      // Always store the real detected location separately from the preview city.
      setDetectedLocation(nextDetected);
      setGeoStatus('success');

      // Only auto-select the preview city when it is an exact supported match;
      // never silently guess or substitute an unsupported city.
      if (matchedDemoCityId) {
        setCityIdState(matchedDemoCityId);
        setSelectedLocalityState(matchedLocality ?? 'All areas');
        setHasExplicitSelection(true);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setGeoStatus('error');
      setGeoError({
        code: 'geocode_failed',
        title: 'Could not look up city name',
        message:
          'We received your coordinates, but the reverse geocoding service could not identify your city. Please pick a city manually below.',
      });
    }
  }, []);

  const isDetectedCityUnsupported = Boolean(
    detectedLocation && !detectedLocation.matchedDemoCityId
  );

  const isPreviewingDifferentCity = Boolean(
    detectedLocation && detectedLocation.matchedDemoCityId !== selectedCity.id
  );

  const displayLocationLabel = useMemo(() => {
    if (selectedLocality && selectedLocality !== 'All areas') {
      return `${selectedLocality}, ${selectedCity.name}`;
    }
    return selectedCity.name;
  }, [selectedCity.name, selectedLocality]);

  const activeDistanceOrigin = useMemo(() => {
    // Only use raw GPS coordinates when the user's detected city matches the active
    // preview city AND they haven't explicitly picked a different locality.
    if (
      detectedLocation &&
      detectedLocation.matchedDemoCityId === selectedCity.id &&
      (selectedLocality === 'All areas' ||
        selectedLocality === detectedLocation.matchedLocality)
    ) {
      return {
        coordinates: detectedLocation.coordinates,
        originLabel: 'your current location',
      };
    }

    if (cities.length === 0) {
      return {
        coordinates: undefined,
        originLabel: selectedCity.name,
      };
    }

    if (selectedLocality && selectedLocality !== 'All areas') {
      const locObj = selectedCity.localities.find(
        (l) => l.name.toLowerCase() === selectedLocality.toLowerCase()
      );
      return {
        coordinates: locObj?.coordinates ?? selectedCity.coordinates,
        originLabel: selectedLocality,
      };
    }

    return {
      coordinates: selectedCity.coordinates,
      originLabel: `${selectedCity.name} center`,
    };
  }, [cities.length, detectedLocation, selectedCity, selectedLocality]);

  const value = useMemo<LocationContextValue>(
    () => ({
      cities,
      citiesLoading,
      citiesError,
      reloadCities,
      selectedCity,
      selectedLocality,
      hasExplicitSelection,
      detectedLocation,
      isPreviewingDifferentCity,
      isDetectedCityUnsupported,
      displayLocationLabel,
      activeDistanceOrigin,
      geoStatus,
      geoError,
      setCityId,
      setLocality,
      selectCityAndLocality,
      requestCurrentLocation,
      clearDetectedLocation,
      clearGeoError,
      resetLocation,
      isLocationModalOpen,
      openLocationModal: () => setIsLocationModalOpen(true),
      closeLocationModal: () => setIsLocationModalOpen(false),
    }),
    [
      cities,
      citiesLoading,
      citiesError,
      reloadCities,
      selectedCity,
      selectedLocality,
      hasExplicitSelection,
      detectedLocation,
      isPreviewingDifferentCity,
      isDetectedCityUnsupported,
      displayLocationLabel,
      activeDistanceOrigin,
      geoStatus,
      geoError,
      setCityId,
      setLocality,
      selectCityAndLocality,
      requestCurrentLocation,
      clearDetectedLocation,
      clearGeoError,
      resetLocation,
      isLocationModalOpen,
    ]
  );

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}

export function useLocation() {
  const ctx = useContext(LocationContext);
  if (!ctx) throw new Error('useLocation must be used within LocationProvider');
  return ctx;
}
