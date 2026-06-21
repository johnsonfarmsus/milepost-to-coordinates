// County-aware search prioritization for WA dispatch.
// Lincoln County, WA is the home base; bordering counties come next; everything
// else in WA falls to the end. Nominatim sometimes returns "Lincoln County" and
// sometimes "Lincoln", so normalize before comparing.

export const HOME_COUNTY = 'Lincoln';

export const BORDERING_COUNTIES = [
  'Okanogan',
  'Ferry',
  'Stevens',
  'Spokane',
  'Whitman',
  'Adams',
  'Grant',
];

const HOME_NORMALIZED = HOME_COUNTY.toLowerCase();
const BORDERING_NORMALIZED = new Set(BORDERING_COUNTIES.map((c) => c.toLowerCase()));

function normalizeCounty(name: string | null | undefined): string {
  if (!name) return '';
  return name.toLowerCase().replace(/\s+county$/i, '').trim();
}

export type CountyTier = 0 | 1 | 2;

export function countyPriority(county: string | null | undefined): CountyTier {
  const n = normalizeCounty(county);
  if (n === HOME_NORMALIZED) return 0;
  if (BORDERING_NORMALIZED.has(n)) return 1;
  return 2;
}

// Pulls a clean county name out of a Nominatim addressdetails object. Falls back
// through county-like fields so we don't miss data when OSM tags a region with
// a different administrative key.
export function extractCounty(address: Record<string, unknown> | undefined): string | null {
  if (!address) return null;
  const raw = address.county ?? address.state_district ?? address['ISO3166-2-lvl6'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(/\s+county$/i, '').trim();
  return trimmed || null;
}

// Stable sort by tier — keeps Nominatim's intra-tier ordering (which already
// reflects relevance) intact.
export function reorderByCountyPriority<T extends { county?: string | null }>(
  results: T[],
): T[] {
  return results
    .map((r, i) => ({ r, i, tier: countyPriority(r.county) }))
    .sort((a, b) => a.tier - b.tier || a.i - b.i)
    .map((x) => x.r);
}
