import { haversineM } from '../../geo';
import { fetchJsonSilent } from '../http';
import { searchWikipedia } from '../poi/wikipedia';
import type { GeoPoint, Poi } from '../../types';

const REGION_TITLE =
  /^(greater )?london$|^united kingdom$|^england$|^uk$|^havering$|^essex$/i;

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isRegionStyleTitle(title: string): boolean {
  return REGION_TITLE.test(title.trim());
}

/** Labels too broad to use as the primary “where am I” focus from geosearch alone. */
export function isTooBroadSettlementLabel(label: string): boolean {
  return isRegionStyleTitle(label);
}

export function titlesMatchSettlement(
  articleTitle: string,
  settlementLabel: string,
): boolean {
  const article = normalizeTitle(articleTitle);
  const label = normalizeTitle(settlementLabel);
  if (!article || !label) {
    return false;
  }
  if (article === label) {
    return true;
  }
  return article.startsWith(`${label},`) || article.includes(label);
}

type OpenSearch = [string[], string[], string[], number[]];

export async function findSettlementArticle(
  center: GeoPoint,
  settlementLabel: string,
  opts?: { allowBroad?: boolean },
): Promise<Poi | null> {
  const label = settlementLabel.trim();
  if (!label) {
    return null;
  }
  if (!opts?.allowBroad && isTooBroadSettlementLabel(label)) {
    return null;
  }

  const nearby = await searchWikipedia(center, 8000, { limit: 25 });
  for (const poi of nearby) {
    if (isRegionStyleTitle(poi.title)) {
      continue;
    }
    if (titlesMatchSettlement(poi.title, label)) {
      return poi;
    }
  }

  const open = await fetchJsonSilent<OpenSearch>(
    'https://en.wikipedia.org/w/api.php?' +
      new URLSearchParams({
        action: 'opensearch',
        search: label,
        limit: '5',
        namespace: '0',
        format: 'json',
        origin: '*',
      }).toString(),
  );
  const titles = open?.[1] ?? [];
  for (const title of titles) {
    if (isRegionStyleTitle(title) || !titlesMatchSettlement(title, label)) {
      continue;
    }
    const hits = await searchWikipedia(center, 20_000, { limit: 30 });
    const match = hits.find(
      p => normalizeTitle(p.title) === normalizeTitle(title),
    );
    if (match && (match.distanceM ?? haversineM(center, match.location)) < 15_000) {
      return match;
    }
  }
  return null;
}