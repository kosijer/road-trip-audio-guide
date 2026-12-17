import {
  layersFromGeocodeResults,
  orderedSettlementLabels,
} from '../services/geocode';

describe('geocode settlement layers', () => {
  it('uses postal_town as wider level for UK sublocality', () => {
    const layers = layersFromGeocodeResults([
      {
        address_components: [
          {
            long_name: 'Clerkenwell',
            short_name: 'Clerkenwell',
            types: ['sublocality_level_1', 'sublocality', 'political'],
          },
          {
            long_name: 'London',
            short_name: 'London',
            types: ['postal_town', 'political'],
          },
        ],
      },
    ]);
    expect(layers?.primarySettlementLabel).toBe('Clerkenwell');
    expect(layers?.widerSettlementLabel).toBe('London');
  });

  it('merges locality from a later political result', () => {
    const layers = layersFromGeocodeResults([
      {
        address_components: [
          {
            long_name: '10',
            short_name: '10',
            types: ['street_number'],
          },
        ],
      },
      {
        address_components: [
          {
            long_name: 'Farringdon',
            short_name: 'Farringdon',
            types: ['neighborhood', 'political'],
          },
          {
            long_name: 'London',
            short_name: 'London',
            types: ['locality', 'political'],
          },
        ],
      },
    ]);
    expect(layers?.primarySettlementLabel).toBe('Farringdon');
    expect(layers?.widerSettlementLabel).toBe('London');
  });

  it('orders borough between neighbourhood and city', () => {
    const tiers = orderedSettlementLabels({
      sublocality: 'Clerkenwell',
      admin3: 'London Borough of Islington',
      locality: 'London',
    });
    expect(tiers).toEqual(['Clerkenwell', 'Islington', 'London']);
  });

  it('surfaces building name separately from area tiers', () => {
    const layers = layersFromGeocodeResults([
      {
        address_components: [
          {
            long_name: 'Turnmill Building',
            short_name: 'Turnmill Building',
            types: ['premise'],
          },
          {
            long_name: 'Clerkenwell',
            short_name: 'Clerkenwell',
            types: ['sublocality', 'political'],
          },
        ],
      },
    ]);
    expect(layers?.buildingLabel).toBe('Turnmill Building');
    expect(layers?.settlementTierLabels).toEqual(['Clerkenwell']);
  });
});