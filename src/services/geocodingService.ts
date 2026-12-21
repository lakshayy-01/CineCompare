import type { Coordinates } from '../utils/distance';

export interface ReverseGeocodeResult {
  city: string;
  locality: string;
  state: string;
  country: string;
  provider: string;
}

/**
 * Replaceable reverse geocoding contract so future authorized location
 * providers (e.g., Google Maps, Mapbox, MapmyIndia) can replace BigDataCloud
 * without changing UI or context code.
 */
export interface ReverseGeocodingService {
  readonly providerName: string;
  reverseGeocode(coords: Coordinates, signal?: AbortSignal): Promise<ReverseGeocodeResult>;
}

interface BigDataCloudResponse {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  countryName?: string;
  localityInfo?: {
    administrative?: Array<{ name?: string; adminLevel?: number; order?: number }>;
    informative?: Array<{ name?: string; description?: string; order?: number }>;
  };
}

function cleanPlaceName(value?: string): string {
  return (value ?? '').trim();
}

export const bigDataCloudGeocodingService: ReverseGeocodingService = {
  providerName: 'BigDataCloud',

  async reverseGeocode(coords: Coordinates, signal?: AbortSignal): Promise<ReverseGeocodeResult> {
    const url = new URL('https://api.bigdatacloud.net/data/reverse-geocode-client');
    url.searchParams.set('latitude', coords.lat.toFixed(6));
    url.searchParams.set('longitude', coords.lng.toFixed(6));
    url.searchParams.set('localityLanguage', 'en');

    const response = await fetch(url.toString(), {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Reverse geocoding service responded with status ${response.status}.`);
    }

    const data = (await response.json()) as BigDataCloudResponse;

    const rawCity = cleanPlaceName(data.city);
    const rawLocality = cleanPlaceName(data.locality);
    const state = cleanPlaceName(data.principalSubdivision);
    const country = cleanPlaceName(data.countryName);

    // Fallback to administrative hierarchy only if city is empty — never invent a guessed city
    let city = rawCity;
    if (!city && data.localityInfo?.administrative) {
      const districtLike = [...data.localityInfo.administrative]
        .sort((a, b) => (b.adminLevel ?? 0) - (a.adminLevel ?? 0))
        .find((entry) => {
          const n = cleanPlaceName(entry.name);
          return n && n.toLowerCase() !== state.toLowerCase() && n.toLowerCase() !== country.toLowerCase();
        });
      city = cleanPlaceName(districtLike?.name);
    }

    if (!city && !rawLocality) {
      throw new Error('Could not identify a city or locality from your current coordinates.');
    }

    return {
      city: city || rawLocality,
      locality: rawLocality && rawLocality.toLowerCase() !== city.toLowerCase() ? rawLocality : '',
      state,
      country,
      provider: 'BigDataCloud',
    };
  },
};

export const activeGeocodingService: ReverseGeocodingService = bigDataCloudGeocodingService;
