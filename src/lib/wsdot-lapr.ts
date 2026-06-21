// WSDOT Local Agency Public Road Data (LAPR) ArcGIS REST client.
// LAPR is the authoritative road inventory for non-state-route roads in
// Washington — county roads, city streets, rural local access, and
// unimproved farm roads that OSM frequently lacks. Each feature carries
// its road name, county FIPS code, and a polyline geometry.

import lineIntersect from '@turf/line-intersect';
import { lineString, featureCollection } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { normalizeRoadName } from './road-name-variants';

const LAPR_URL =
  'https://data.wsdot.wa.gov/arcgis/rest/services/Shared/LocalAgencyPublicRoadData/FeatureServer/0/query';

const PAGE_SIZE = 1000;
const MAX_PAGES = 5; // safety cap; a single road name should never exceed this

export type LaprSegment = {
  roadName: string;
  roadNumber: string | null;
  countyFips: string | null;
  jurisdiction: string | null;
  functionalClass: string | null;
  routeIdentifier: string | null;
  paths: Array<Array<[number, number]>>;
};

type ArcgisFeature = {
  attributes: Record<string, unknown>;
  geometry?: { paths?: Array<Array<[number, number]>> };
};

type ArcgisResponse = {
  features?: ArcgisFeature[];
  exceededTransferLimit?: boolean;
  error?: { code?: number; message?: string };
};

function escapeSqlLiteral(s: string): string {
  return s.replace(/'/g, "''");
}

// ArcGIS REST uses standard SQL `LIKE` with `%` wildcards. We OR a LIKE
// clause per name variant so suffix/direction/number drift between user
// input and the LAPR `RoadName` field still matches.
function buildRoadNameClause(name: string): string {
  const variants = normalizeRoadName(name);
  const escaped = (variants.length ? variants : [name]).map(escapeSqlLiteral);
  return escaped.map((v) => `RoadName LIKE '%${v}%'`).join(' OR ');
}

function buildCountyClause(countyFips: string | string[] | undefined): string | null {
  if (!countyFips) return null;
  if (Array.isArray(countyFips)) {
    if (countyFips.length === 0) return null;
    const list = countyFips.map((f) => `'${escapeSqlLiteral(f)}'`).join(', ');
    return `CountyFIPSLongPlaceCode IN (${list})`;
  }
  return `CountyFIPSLongPlaceCode = '${escapeSqlLiteral(countyFips)}'`;
}

function buildWhere(name: string, countyFips: string | string[] | undefined): string {
  const nameClause = `(${buildRoadNameClause(name)})`;
  const countyClause = buildCountyClause(countyFips);
  return countyClause ? `${nameClause} AND ${countyClause}` : nameClause;
}

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature): LaprSegment | null {
  const attrs = f.attributes ?? {};
  const roadName = attrString(attrs, 'RoadName');
  if (!roadName) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    roadName,
    roadNumber: attrString(attrs, 'RoadNumber'),
    countyFips: attrString(attrs, 'CountyFIPSLongPlaceCode'),
    jurisdiction: attrString(attrs, 'Jurisdiction'),
    functionalClass: attrString(attrs, 'FederalFunctionalClassDesc'),
    routeIdentifier: attrString(attrs, 'RouteIdentifier'),
    paths: paths.filter((p) => Array.isArray(p) && p.length >= 2),
  };
}

export async function fetchRoadSegments(
  name: string,
  countyFips?: string | string[],
): Promise<LaprSegment[]> {
  const trimmed = name.trim();
  if (!trimmed) return [];

  const where = buildWhere(trimmed, countyFips);
  const segments: LaprSegment[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields:
        'RoadName,RoadNumber,CountyFIPSLongPlaceCode,Jurisdiction,FederalFunctionalClassDesc,RouteIdentifier',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
      resultOffset: String(page * PAGE_SIZE),
      resultRecordCount: String(PAGE_SIZE),
    });
    const url = `${LAPR_URL}?${params.toString()}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`WSDOT LAPR error: ${res.status}`);
    }
    const data = (await res.json()) as ArcgisResponse;
    if (data.error) {
      throw new Error(`WSDOT LAPR error: ${data.error.message ?? data.error.code ?? 'unknown'}`);
    }
    const features = data.features ?? [];
    for (const f of features) {
      const seg = featureToSegment(f);
      if (seg) segments.push(seg);
    }
    if (!data.exceededTransferLimit) break;
  }

  return segments;
}

export function convertToGeoJSONLineStrings(
  segment: LaprSegment,
): Feature<LineString>[] {
  const out: Feature<LineString>[] = [];
  for (const path of segment.paths) {
    const coords: [number, number][] = [];
    for (const pt of path) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      coords.push([lon, lat]);
    }
    if (coords.length >= 2) {
      out.push(
        lineString(coords, {
          name: segment.roadName,
          county: segment.countyFips,
        }),
      );
    }
  }
  return out;
}

function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000;
  const x = ((bLon - aLon) * Math.PI) / 180 * Math.cos(((aLat + bLat) / 2) * Math.PI / 180);
  const y = ((bLat - aLat) * Math.PI) / 180;
  return Math.sqrt(x * x + y * y) * R;
}

export function findIntersections(
  segmentsA: Feature<LineString>[],
  segmentsB: Feature<LineString>[],
  thresholdMeters = 50,
): Array<{ lat: number; lon: number }> {
  const points: Array<{ lat: number; lon: number }> = [];
  for (const a of segmentsA) {
    for (const b of segmentsB) {
      const crossings = lineIntersect(featureCollection([a]), featureCollection([b]));
      for (const f of crossings.features) {
        const [lon, lat] = f.geometry.coordinates as [number, number];
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        points.push({ lat, lon });
      }
    }
  }
  const deduped: Array<{ lat: number; lon: number }> = [];
  for (const p of points) {
    let dup = false;
    for (const q of deduped) {
      if (distanceMeters(p.lat, p.lon, q.lat, q.lon) < thresholdMeters) {
        dup = true;
        break;
      }
    }
    if (!dup) deduped.push(p);
  }
  return deduped;
}

// Most-common-county FIPS across a set of segments. Used to label the
// resulting intersection with a county when LAPR returns multiple segments
// spanning more than one county (rare, but happens on rural roads that
// straddle a line). Falls back to the first non-null county.
export function dominantCountyFips(segments: LaprSegment[]): string | null {
  if (!segments.length) return null;
  const counts = new Map<string, number>();
  for (const s of segments) {
    if (!s.countyFips) continue;
    counts.set(s.countyFips, (counts.get(s.countyFips) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [fips, count] of counts) {
    if (count > bestCount) {
      best = fips;
      bestCount = count;
    }
  }
  return best;
}
