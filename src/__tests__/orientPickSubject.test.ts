import type { Poi } from '../types';
import {
  buildSettlementSubject,
  buildVenueSubject,
  pickOrientFocus,
  poiLooksDefunct,
  venueIsSpecific,
  venueIsVisitDefault,
} from '../services/orient/pickSubject';

function poi(overrides: Partial<Poi> & Pick<Poi, 'title'>): Poi {
  return {
    id: overrides.id ?? 'p1',
    title: overrides.title,
    summary: overrides.summary ?? 'A historic church in the area.',
    location: overrides.location ?? { latitude: 51.5, longitude: 0.1 },
    source: overrides.source ?? 'wikipedia',
    extractLength: overrides.extractLength ?? 400,
    isOutdoor: overrides.isOutdoor ?? false,
    isIndoorVenue: overrides.isIndoorVenue ?? true,
    distanceM: overrides.distanceM,
  };
}

describe('orient pickSubject', () => {
  it('defaults to finest settlement with broader tier chips', () => {
    const chain = [
      buildSettlementSubject('Clerkenwell', 'London', null),
      buildSettlementSubject('Islington', 'London', null),
      buildSettlementSubject('London', 'London', null),
    ];
    const picked = pickOrientFocus({
      settlementChain: chain,
      buildingSubject: buildSettlementSubject('Turnmill Building', 'London', null),
      venue: null,
      venuePoi: null,
    });
    expect(picked.default.title).toBe('Clerkenwell');
    expect(picked.alternates.map(a => a.title)).toEqual([
      'Turnmill Building',
      'Islington',
      'London',
    ]);
  });

  it('defaults to museum when inside and offers area chips', () => {
    const museumPoi = poi({
      title: 'British Museum',
      distanceM: 25,
      summary: 'A public museum of human history.',
    });
    expect(venueIsVisitDefault(museumPoi)).toBe(true);
    const chain = [
      buildSettlementSubject('Bloomsbury', 'London', null),
      buildSettlementSubject('London', 'London', null),
    ];
    const picked = pickOrientFocus({
      settlementChain: chain,
      buildingSubject: null,
      venue: buildVenueSubject(museumPoi),
      venuePoi: museumPoi,
    });
    expect(picked.default.title).toBe('British Museum');
    expect(picked.alternates.map(a => a.title)).toEqual(['Bloomsbury', 'London']);
  });

  it('skips defunct nightclub as useful venue', () => {
    const venuePoi = poi({
      title: 'Trade',
      distanceM: 40,
      summary: 'A former gay nightclub, closed in 2007.',
    });
    expect(poiLooksDefunct(venuePoi)).toBe(true);
    expect(venueIsSpecific(venuePoi)).toBe(false);
    const primary = buildSettlementSubject('Clerkenwell', 'London', null);
    const picked = pickOrientFocus({
      settlementChain: [primary, buildSettlementSubject('London', 'London', null)],
      buildingSubject: null,
      venue: buildVenueSubject(venuePoi),
      venuePoi: venuePoi,
    });
    expect(picked.default.title).toBe('Clerkenwell');
    expect(picked.alternates.some(a => a.title === 'Trade')).toBe(false);
  });
});