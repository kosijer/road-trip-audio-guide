import { config } from '../config';
import type { GeoPoint } from '../types';
import { fetchJson } from './http';

export type GeocodedPlace = GeoPoint & { formattedAddress: string };

export type ReverseGeocodeResult = GeoPoint & {
  formattedAddress: string;
  /** Finest useful label (e.g. Farringdon, Romford). */
  primarySettlementLabel: string;
  /** Broader area when distinct (e.g. London above Farringdon). */
  widerSettlementLabel?: string;
  /** @deprecated use primarySettlementLabel */
  settlementLabel: string;
};

function pickAddressComponent(
  components: Array<{ long_name: string; short_name: string; types: string[] }>,
  types: string[],
): string | null {
  for (const type of types) {
    const hit = components.find(c => c.types.includes(type));
    if (hit?.long_name?.trim()) {
      return hit.long_name.trim();
    }
  }
  return null;
}

/**
 * Resolve coordinates to a human settlement label (locality / postal town).
 */
export async function reverseGeocode(
  point: GeoPoint,
): Promise<ReverseGeocodeResult | null> {
  if (!config.googleMapsApiKey) {
    return null;
  }
  const latlng = `${point.latitude},${point.longitude}`;
  let data: {
    results?: Array<{
      formatted_address?: string;
      address_components?: Array<{
        long_name: string;
        short_name: string;
        types: string[];
      }>;
    }>;
    status?: string;
  };
  try {
    data = await fetchJson(
      `https://maps.googleapis.com/maps/api/geocode/json?${new URLSearchParams({
        latlng,
        key: config.googleMapsApiKey,
      }).toString()}`,
    );
  } catch (error) {
    console.warn('reverse geocode network failed', error);
    throw new Error('network_failed');
  }
  const row = data?.results?.[0];
  if (!row) {
    return null;
  }
  const components = row.address_components ?? [];
  const neighborhood = pickAddressComponent(components, ['neighborhood']);
  const sublocality = pickAddressComponent(components, [
    'sublocality',
    'sublocality_level_1',
  ]);
  const postalTown = pickAddressComponent(components, ['postal_town']);
  const locality = pickAddressComponent(components, ['locality']);
  const admin2 = pickAddressComponent(components, [
    'administrative_area_level_2',
  ]);

  const primarySettlementLabel =
    neighborhood ||
    sublocality ||
    postalTown ||
    locality ||
    admin2 ||
    row.formatted_address?.split(',')[0]?.trim() ||
    '';

  let widerSettlementLabel: string | undefined;
  if (primarySettlementLabel) {
    if (
      (neighborhood || sublocality || postalTown) &&
      locality &&
      locality.toLowerCase() !== primarySettlementLabel.toLowerCase()
    ) {
      widerSettlementLabel = locality;
    } else if (
      postalTown &&
      locality &&
      primarySettlementLabel === postalTown &&
      locality.toLowerCase() !== postalTown.toLowerCase()
    ) {
      widerSettlementLabel = locality;
    } else if (
      locality &&
      admin2 &&
      primarySettlementLabel === locality &&
      admin2.toLowerCase() !== locality.toLowerCase()
    ) {
      widerSettlementLabel = admin2;
    }
  }

  if (!primarySettlementLabel) {
    return null;
  }
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    formattedAddress: row.formatted_address ?? primarySettlementLabel,
    primarySettlementLabel,
    widerSettlementLabel,
    settlementLabel: primarySettlementLabel,
  };
}

/**
 * Resolve a place name / address to coordinates.
 * Uses Places Text Search (same API as opening-hours lookup).
 */
export async function geocodeQuery(query: string): Promise<GeocodedPlace | null> {
  const address = query.trim();
  if (!config.googleMapsApiKey || !address) {
    return null;
  }
  let data: {
    places?: Array<{
      formattedAddress?: string;
      displayName?: { text?: string };
      location?: { latitude?: number; longitude?: number };
    }>;
  };
  try {
    data = await fetchJson(
      'https://places.googleapis.com/v1/places:searchText',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': config.googleMapsApiKey,
          'X-Goog-FieldMask':
            'places.formattedAddress,places.displayName,places.location',
        },
        body: JSON.stringify({
          textQuery: address,
          maxResultCount: 1,
        }),
      },
    );
  } catch (error) {
    console.warn('geocode network failed', error);
    throw new Error('network_failed');
  }
  const place = data?.places?.[0];
  const lat = place?.location?.latitude;
  const lon = place?.location?.longitude;
  if (
    !place ||
    lat == null ||
    lon == null ||
    Number.isNaN(lat) ||
    Number.isNaN(lon)
  ) {
    console.warn('geocode no result', address);
    return null;
  }
  return {
    latitude: lat,
    longitude: lon,
    formattedAddress:
      place.formattedAddress || place.displayName?.text || address,
  };
}
