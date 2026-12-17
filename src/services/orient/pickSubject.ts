import { haversineM } from '../../geo';
import { interestingness, scoreKeywords } from '../poi/score';
import { isRegionStyleTitle } from './settlementArticle';
import type { GeoPoint, Poi } from '../../types';
import type { OrientResolution, OrientSubject } from './types';

export const VENUE_CHIP_MAX_M = 80;
const MIN_KEYWORD_SCORE = 3;
const MIN_INTERESTINGNESS = 5;

const DEFUNCT_PATTERN =
  /\b(former|formerly|closed|disused|demolished|demolition|ceased|was a|no longer|shut down|defunct|replaced by)\b/i;

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

export function poiLooksDefunct(poi: Poi): boolean {
  const text = `${poi.title} ${poi.summary}`;
  return DEFUNCT_PATTERN.test(text);
}

export function venueIsSpecific(poi: Poi): boolean {
  if (poiLooksDefunct(poi)) {
    return false;
  }
  return (
    poi.isIndoorVenue ||
    scoreKeywords(poi.title, poi.summary) >= MIN_KEYWORD_SCORE ||
    interestingness(poi.title, poi.summary, poi.extractLength) >=
      MIN_INTERESTINGNESS
  );
}

export function filterVenueCandidates(
  pois: Poi[],
  center: GeoPoint,
): Poi[] {
  return pois
    .map(poi => ({
      ...poi,
      distanceM: poi.distanceM ?? haversineM(center, poi.location),
    }))
    .filter(poi => {
      if (isRegionStyleTitle(poi.title)) {
        return false;
      }
      if (poiLooksDefunct(poi)) {
        return false;
      }
      if ((poi.distanceM ?? 0) > VENUE_CHIP_MAX_M) {
        return false;
      }
      return venueIsSpecific(poi);
    })
    .sort(
      (a, b) =>
        (a.distanceM ?? 0) - (b.distanceM ?? 0) ||
        interestingness(b.title, b.summary, b.extractLength) -
          interestingness(a.title, a.summary, a.extractLength),
    );
}

export function buildVenueSubject(poi: Poi): OrientSubject {
  return {
    kind: 'venue',
    title: poi.title,
    summary: poi.summary,
    poi,
  };
}

export function buildSettlementSubject(
  settlementLabel: string,
  formattedAddress: string | undefined,
  article: Poi | null,
): OrientSubject {
  if (article) {
    return {
      kind: 'settlement',
      title: settlementLabel || article.title,
      summary: article.summary,
      formattedAddress,
      poi: article,
    };
  }
  return {
    kind: 'settlement',
    title: settlementLabel,
    summary: '',
    formattedAddress,
  };
}

/** Default is always the finest settlement; chips = wider area, then nearby venue. */
export function pickSettlementFocus(
  primarySettlement: OrientSubject,
  widerSettlement: OrientSubject | null,
  venue: OrientSubject | null,
  venuePoi: Poi | null,
): OrientResolution {
  const alternates: OrientSubject[] = [];

  if (
    widerSettlement?.title.trim() &&
    normalizeName(widerSettlement.title) !==
      normalizeName(primarySettlement.title)
  ) {
    alternates.push(widerSettlement);
  }

  if (
    venue &&
    venuePoi &&
    venueIsSpecific(venuePoi) &&
    normalizeName(venue.title) !== normalizeName(primarySettlement.title) &&
    !alternates.some(a => normalizeName(a.title) === normalizeName(venue.title))
  ) {
    alternates.push(venue);
  }

  return {
    default: primarySettlement,
    alternates: alternates.slice(0, 2),
  };
}

/** @deprecated use pickSettlementFocus */
export function pickDefaultAndAlternates(
  venue: OrientSubject | null,
  settlement: OrientSubject,
  venuePoi: Poi | null,
): OrientResolution {
  return pickSettlementFocus(settlement, null, venue, venuePoi);
}