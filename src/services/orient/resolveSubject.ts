import type { GeoPoint } from '../../types';
import { reverseGeocode } from '../geocode';
import { discoverPois } from '../poi/discover';
import {
  findSettlementArticle,
  isTooBroadSettlementLabel,
} from './settlementArticle';
import {
  buildSettlementSubject,
  buildVenueSubject,
  filterVenueCandidates,
  pickOrientFocus,
} from './pickSubject';
import type { OrientResolution } from './types';

const VENUE_DISCOVERY_RADIUS_M = 120;

export async function resolveOrientSubjects(
  center: GeoPoint,
): Promise<OrientResolution> {
  const rev = await reverseGeocode(center);
  const tierLabels =
    rev?.settlementTierLabels?.filter(Boolean) ??
    [
      rev?.primarySettlementLabel?.trim() ||
        rev?.settlementLabel?.trim() ||
        rev?.formattedAddress?.split(',')[0]?.trim() ||
        'here',
    ];

  const [tierArticles, discovered] = await Promise.all([
    Promise.all(
      tierLabels.map((label, index) =>
        findSettlementArticle(center, label, {
          allowBroad:
            index > 0 || isTooBroadSettlementLabel(label),
        }),
      ),
    ),
    discoverPois(center, VENUE_DISCOVERY_RADIUS_M),
  ]);

  const settlementChain = tierLabels.map((label, index) =>
    buildSettlementSubject(label, rev?.formattedAddress, tierArticles[index]),
  );

  const buildingLabel = rev?.buildingLabel?.trim();
  const buildingSubject = buildingLabel
    ? buildSettlementSubject(buildingLabel, rev?.formattedAddress, null)
    : null;

  const venues = filterVenueCandidates(discovered, center);
  const bestVenue = venues[0] ?? null;
  const venue = bestVenue ? buildVenueSubject(bestVenue) : null;

  return pickOrientFocus({
    settlementChain,
    buildingSubject,
    venue,
    venuePoi: bestVenue,
  });
}

export type { OrientResolution, OrientSubject } from './types';