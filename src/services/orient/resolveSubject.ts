import type { GeoPoint } from '../../types';
import { reverseGeocode } from '../geocode';
import { discoverPois } from '../poi/discover';
import { findSettlementArticle } from './settlementArticle';
import {
  buildSettlementSubject,
  buildVenueSubject,
  filterVenueCandidates,
  pickSettlementFocus,
} from './pickSubject';
import type { OrientResolution } from './types';

const VENUE_DISCOVERY_RADIUS_M = 120;

export async function resolveOrientSubjects(
  center: GeoPoint,
): Promise<OrientResolution> {
  const rev = await reverseGeocode(center);
  const primaryLabel =
    rev?.primarySettlementLabel?.trim() ||
    rev?.settlementLabel?.trim() ||
    rev?.formattedAddress?.split(',')[0]?.trim() ||
    'here';
  const widerLabel = rev?.widerSettlementLabel?.trim();

  const [primaryArticle, widerArticle, discovered] = await Promise.all([
    findSettlementArticle(center, primaryLabel),
    widerLabel
      ? findSettlementArticle(center, widerLabel, { allowBroad: true })
      : Promise.resolve(null),
    discoverPois(center, VENUE_DISCOVERY_RADIUS_M),
  ]);

  const venues = filterVenueCandidates(discovered, center);
  const bestVenue = venues[0] ?? null;
  const primarySettlement = buildSettlementSubject(
    primaryLabel,
    rev?.formattedAddress,
    primaryArticle,
  );
  const widerSettlement = widerLabel
    ? buildSettlementSubject(widerLabel, rev?.formattedAddress, widerArticle)
    : null;
  const venue = bestVenue ? buildVenueSubject(bestVenue) : null;

  return pickSettlementFocus(
    primarySettlement,
    widerSettlement,
    venue,
    bestVenue,
  );
}

export type { OrientResolution, OrientSubject } from './types';