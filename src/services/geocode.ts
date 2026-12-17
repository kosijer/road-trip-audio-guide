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
  /** Geographic tiers fine → broad (e.g. Clerkenwell, Islington, London). */
  settlementTierLabels: string[];
  /** Named building from geocode when distinct from area tiers. */
  buildingLabel?: string;
  /** @deprecated use primarySettlementLabel */
  settlementLabel: string;
};

type AddressComponent = {
  long_name: string;
  short_name: string;
  types: string[];
};

function pickAddressComponent(
  components: AddressComponent[],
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

function normLabel(value: string): string {
  return value.trim().toLowerCase();
}

export type SettlementLayers = {
  premise?: string;
  neighborhood?: string;
  sublocality?: string;
  postalTown?: string;
  locality?: string;
  admin3?: string;
  admin2?: string;
  primarySettlementLabel: string;
  widerSettlementLabel?: string;
  settlementTierLabels: string[];
  buildingLabel?: string;
};

function isSkipWiderLabel(label: string): boolean {
  return /^(greater london|inner london|outer london|england|united kingdom|uk)$/i.test(
    label.trim(),
  );
}

function normalizeBoroughLabel(label: string): string {
  return label.replace(/^London Borough of /i, '').trim();
}

/** Fine → broad geographic labels (no building name). */
export function orderedSettlementLabels(
  layers: Omit<SettlementLayers, 'primarySettlementLabel' | 'widerSettlementLabel' | 'settlementTierLabels' | 'buildingLabel'>,
): string[] {
  const ordered: string[] = [];
  const push = (raw?: string) => {
    if (!raw?.trim()) {
      return;
    }
    const label = raw.trim();
    if (isSkipWiderLabel(label)) {
      return;
    }
    const key = normLabel(label);
    if (ordered.some(existing => normLabel(existing) === key)) {
      return;
    }
    ordered.push(label);
  };

  push(layers.neighborhood);
  push(layers.sublocality);
  if (layers.admin3) {
    push(normalizeBoroughLabel(layers.admin3));
  }
  if (layers.admin2) {
    const borough = normalizeBoroughLabel(layers.admin2);
    if (!isSkipWiderLabel(borough)) {
      push(borough);
    }
  }
  push(layers.locality);
  if (layers.postalTown) {
    const city = layers.locality;
    if (!city || normLabel(city) !== normLabel(layers.postalTown)) {
      push(layers.postalTown);
    }
  }

  return ordered;
}

/** Merge components from every reverse-geocode hit (street vs political types). */
export function layersFromGeocodeResults(
  results: Array<{ address_components?: AddressComponent[] }>,
): SettlementLayers | null {
  let premise: string | undefined;
  let neighborhood: string | undefined;
  let sublocality: string | undefined;
  let postalTown: string | undefined;
  let locality: string | undefined;
  let admin3: string | undefined;
  let admin2: string | undefined;

  for (const row of results) {
    const components = row.address_components ?? [];
    premise ??=
      pickAddressComponent(components, [
        'premise',
        'establishment',
        'point_of_interest',
      ]) ?? undefined;
    neighborhood ??= pickAddressComponent(components, ['neighborhood']) ?? undefined;
    sublocality ??=
      pickAddressComponent(components, [
        'sublocality',
        'sublocality_level_1',
      ]) ?? undefined;
    postalTown ??= pickAddressComponent(components, ['postal_town']) ?? undefined;
    locality ??= pickAddressComponent(components, ['locality']) ?? undefined;
    admin3 ??=
      pickAddressComponent(components, ['administrative_area_level_3']) ??
      undefined;
    admin2 ??=
      pickAddressComponent(components, ['administrative_area_level_2']) ??
      undefined;
  }

  const layerSlice = {
    premise,
    neighborhood,
    sublocality,
    postalTown,
    locality,
    admin3,
    admin2,
  };
  const settlementTierLabels = orderedSettlementLabels(layerSlice);
  const primarySettlementLabel =
    settlementTierLabels[0] ||
    neighborhood ||
    sublocality ||
    postalTown ||
    locality ||
    admin2 ||
    '';

  let buildingLabel: string | undefined;
  if (premise?.trim()) {
    const pNorm = normLabel(premise);
    const matchesArea = settlementTierLabels.some(
      label => normLabel(label) === pNorm,
    );
    if (!matchesArea) {
      buildingLabel = premise.trim();
    }
  }

  if (!primarySettlementLabel) {
    return null;
  }

  const fine = neighborhood || sublocality;
  const primaryNorm = normLabel(primarySettlementLabel);
  let widerSettlementLabel: string | undefined;

  if (
    fine &&
    locality &&
    normLabel(locality) !== primaryNorm
  ) {
    widerSettlementLabel = locality;
  } else if (
    (fine || sublocality) &&
    postalTown &&
    normLabel(postalTown) !== primaryNorm &&
    (!widerSettlementLabel ||
      normLabel(postalTown) !== normLabel(widerSettlementLabel))
  ) {
    // UK: Clerkenwell (sublocality) + postal_town London without separate locality.
    widerSettlementLabel = postalTown;
  } else if (
    postalTown &&
    locality &&
    primaryNorm === normLabel(postalTown) &&
    normLabel(locality) !== primaryNorm
  ) {
    widerSettlementLabel = locality;
  } else if (
    locality &&
    admin2 &&
    primaryNorm === normLabel(locality) &&
    normLabel(admin2) !== primaryNorm
  ) {
    widerSettlementLabel = admin2;
  }

  return {
    ...layerSlice,
    primarySettlementLabel,
    widerSettlementLabel,
    settlementTierLabels,
    buildingLabel,
  };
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
  const layers = layersFromGeocodeResults(data?.results ?? []);
  const primarySettlementLabel =
    layers?.primarySettlementLabel ||
    row.formatted_address?.split(',')[0]?.trim() ||
    '';

  if (!primarySettlementLabel) {
    return null;
  }
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    formattedAddress: row.formatted_address ?? primarySettlementLabel,
    primarySettlementLabel,
    widerSettlementLabel: layers?.widerSettlementLabel,
    settlementTierLabels:
      layers?.settlementTierLabels ??
      (primarySettlementLabel ? [primarySettlementLabel] : []),
    buildingLabel: layers?.buildingLabel,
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
