import { haversineM } from '../../geo';
import { interestingness, scoreKeywords } from '../poi/score';
import { isRegionStyleTitle } from './settlementArticle';
import type { GeoPoint, Poi } from '../../types';
import type { OrientResolution, OrientSubject } from './types';

export const VENUE_CHIP_MAX_M = 80;
export const VENUE_DEFAULT_MAX_M = 40;
export const MAX_ORIENT_ALTERNATES = 5;

const MIN_KEYWORD_SCORE = 3;
const MIN_INTERESTINGNESS = 5;

const DEFUNCT_PATTERN =
  /\b(former|formerly|closed|disused|demolished|demolition|ceased|was a|no longer|shut down|defunct|replaced by)\b/i;

const VISIT_DEFAULT_PATTERN =
  /\b(museum|gallery|church|cathedral|mosque|temple|synagogue|monument|abbey|palace|castle|memorial|exhibition|mausoleum|basilica)\b/i;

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

/** Museums and similar: default subject when you are inside, not the borough. */
export function venueIsVisitDefault(poi: Poi): boolean {
  if (!venueIsSpecific(poi)) {
    return false;
  }
  const dist = poi.distanceM ?? Infinity;
  if (dist > VENUE_DEFAULT_MAX_M) {
    return false;
  }
  const text = `${poi.title} ${poi.summary}`;
  if (VISIT_DEFAULT_PATTERN.test(text)) {
    return true;
  }
  if (
    poi.isIndoorVenue &&
    interestingness(poi.title, poi.summary, poi.extractLength) >= 10
  ) {
    return true;
  }
  return dist <= 22 && poi.isIndoorVenue;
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

function pushAlternate(
  alternates: OrientSubject[],
  subject: OrientSubject | null | undefined,
  defaultSubject: OrientSubject,
) {
  if (!subject?.title.trim()) {
    return;
  }
  if (normalizeName(subject.title) === normalizeName(defaultSubject.title)) {
    return;
  }
  if (
    alternates.some(a => normalizeName(a.title) === normalizeName(subject.title))
  ) {
    return;
  }
  alternates.push(subject);
}

export function pickOrientFocus(input: {
  settlementChain: OrientSubject[];
  buildingSubject: OrientSubject | null;
  venue: OrientSubject | null;
  venuePoi: Poi | null;
}): OrientResolution {
  const { settlementChain, buildingSubject, venue, venuePoi } = input;
  const finestSettlement = settlementChain[0];

  let defaultSubject: OrientSubject =
    finestSettlement ??
    buildingSubject ?? {
      kind: 'settlement',
      title: '',
      summary: '',
    };

  if (venue && venuePoi && venueIsVisitDefault(venuePoi)) {
    defaultSubject = venue;
  }

  const alternates: OrientSubject[] = [];

  if (defaultSubject.kind === 'venue') {
    pushAlternate(alternates, buildingSubject, defaultSubject);
    for (const tier of settlementChain) {
      pushAlternate(alternates, tier, defaultSubject);
    }
  } else {
    pushAlternate(alternates, buildingSubject, defaultSubject);
    for (const tier of settlementChain.slice(1)) {
      pushAlternate(alternates, tier, defaultSubject);
    }
    if (venue && venuePoi && venueIsSpecific(venuePoi)) {
      pushAlternate(alternates, venue, defaultSubject);
    }
  }

  return {
    default: defaultSubject,
    alternates: alternates.slice(0, MAX_ORIENT_ALTERNATES),
  };
}

/** @deprecated use pickOrientFocus */
export function pickSettlementFocus(
  primarySettlement: OrientSubject,
  widerSettlement: OrientSubject | null,
  venue: OrientSubject | null,
  venuePoi: Poi | null,
): OrientResolution {
  const chain = [primarySettlement];
  if (
    widerSettlement &&
    normalizeName(widerSettlement.title) !==
      normalizeName(primarySettlement.title)
  ) {
    chain.push(widerSettlement);
  }
  return pickOrientFocus({
    settlementChain: chain,
    buildingSubject: null,
    venue,
    venuePoi,
  });
}