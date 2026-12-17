import {
  isRegionStyleTitle,
  titlesMatchSettlement,
} from '../services/orient/settlementArticle';

describe('settlementArticle helpers', () => {
  it('flags region-level titles', () => {
    expect(isRegionStyleTitle('London')).toBe(true);
    expect(isRegionStyleTitle('Greater London')).toBe(true);
    expect(isRegionStyleTitle('Romford')).toBe(false);
  });

  it('matches settlement labels to article titles', () => {
    expect(titlesMatchSettlement('Romford', 'Romford')).toBe(true);
    expect(titlesMatchSettlement('Romford, Essex', 'Romford')).toBe(true);
    expect(titlesMatchSettlement('London', 'Romford')).toBe(false);
  });
});