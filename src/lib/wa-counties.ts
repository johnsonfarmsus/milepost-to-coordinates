// Washington county FIPS codes for the WSDOT LAPR ArcGIS service, plus
// the county-priority tier used to favor the home county (Lincoln) over
// bordering counties over everything else. The string-name versions live
// in `county-priority.ts` (Nominatim returns names, not FIPS codes).

export const HOME_COUNTY_FIPS = '53043';

export const BORDERING_COUNTY_FIPS: readonly string[] = [
  '53047', // Okanogan
  '53019', // Ferry
  '53065', // Stevens
  '53063', // Spokane
  '53075', // Whitman
  '53001', // Adams
  '53025', // Grant
];

export const COUNTY_FIPS_TO_NAME: Record<string, string> = {
  '53043': 'Lincoln',
  '53047': 'Okanogan',
  '53019': 'Ferry',
  '53065': 'Stevens',
  '53063': 'Spokane',
  '53075': 'Whitman',
  '53001': 'Adams',
  '53025': 'Grant',
};

export function fipsToCountyName(fips: string | null | undefined): string | null {
  if (!fips) return null;
  return COUNTY_FIPS_TO_NAME[fips] ?? null;
}

export type CountyTier = 0 | 1 | 2;

export function countyPriorityByFips(fips: string | null | undefined): CountyTier {
  if (!fips) return 2;
  if (fips === HOME_COUNTY_FIPS) return 0;
  if (BORDERING_COUNTY_FIPS.includes(fips)) return 1;
  return 2;
}
