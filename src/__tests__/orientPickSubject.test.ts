import type { Poi } from '../types';
import {
  buildSettlementSubject,
  buildVenueSubject,
  pickSettlementFocus,
  poiLooksDefunct,
  venueIsSpecific,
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
  it('defaults to primary settlement', () => {
    const primary = buildSettlementSubject('Farringdon', 'Farringdon, London', null);
    const picked = pickSettlementFocus(primary, null, null, null);
    expect(picked.default.title).toBe('Farringdon');
    expect(picked.alternates).toHaveLength(0);
  });

  it('offers wider settlement before venue chip', () => {
    const primary = buildSettlementSubject('Farringdon', 'Farringdon, London', null);
    const wider = buildSettlementSubject('London', 'London, UK', null);
    const venuePoi = poi({
      title: 'Trade',
      distanceM: 40,
      summary: 'A former gay nightclub, closed in 2007.',
    });
    expect(poiLooksDefunct(venuePoi)).toBe(true);
    expect(venueIsSpecific(venuePoi)).toBe(false);
    const picked = pickSettlementFocus(
      primary,
      wider,
      buildVenueSubject(venuePoi),
      venuePoi,
    );
    expect(picked.default.title).toBe('Farringdon');
    expect(picked.alternates.map(a => a.title)).toEqual(['London']);
  });

  it('can add venue chip when still operating and nearby', () => {
    const primary = buildSettlementSubject('Farringdon', 'Farringdon, London', null);
    const wider = buildSettlementSubject('London', 'London, UK', null);
    const venuePoi = poi({
      title: 'Westminster Abbey',
      distanceM: 45,
    });
    const picked = pickSettlementFocus(
      primary,
      wider,
      buildVenueSubject(venuePoi),
      venuePoi,
    );
    expect(picked.default.title).toBe('Farringdon');
    expect(picked.alternates.map(a => a.title)).toEqual([
      'London',
      'Westminster Abbey',
    ]);
  });

  it('rejects generic bench as venue', () => {
    const venuePoi = poi({
      title: 'Bench',
      distanceM: 20,
      isIndoorVenue: false,
      summary: 'A bench.',
      extractLength: 20,
    });
    expect(venueIsSpecific(venuePoi)).toBe(false);
    const primary = buildSettlementSubject('Ilford', 'Ilford', null);
    const picked = pickSettlementFocus(
      primary,
      null,
      buildVenueSubject(venuePoi),
      venuePoi,
    );
    expect(picked.alternates).toHaveLength(0);
  });
});