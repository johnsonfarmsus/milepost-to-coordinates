// BLM Ground Transportation (GTRN) ArcGIS REST client. The OR/WA GTRN layer
// holds road geometry for BLM-managed lands across Oregon and Washington —
// forest service tie-ins, rural access spurs, and named two-tracks that
// LAPR and OSM both routinely miss. Pattern mirrors `wsdot-lapr.ts`: page
// through `LIKE`-clause WHERE queries, return raw segments, defer
// geometry conversion and intersection to the caller.
//
// `ROADNAME` is the primary attribute (50 char limit). `ROADNAME2` is a
// distinct alternate name (some roads carry both a forest-service number
// and a local descriptive name); we OR both into the WHERE clause so
// neither side of that mismatch sinks the query.

import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { normalizeRoadName } from './road-name-variants';
import type { BBox } from './county-bboxes';

const BLM_URL =
  'https://gis.blm.gov/orarcgis/rest/services/Facility/BLM_OR_GTRN_PUB_Roads/MapServer/3/query';

const PAGE_SIZE = 1000;
const MAX_PAGES = 5;
const FETCH_TIMEOUT_MS = 8000;

export type BlmSegment = {
  roadName: string;
  roadName2: string | null;
  blmRdNum: string | null;
  usfsRdNum: string | null;
  countyRdNum: string | null;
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

function buildRoadNameClause(name: string): string {
  const variants = normalizeRoadName(name);
  const escaped = (variants.length ? variants : [name]).map(escapeSqlLiteral);
  const parts: string[] = [];
  for (const v of escaped) {
    parts.push(`ROADNAME LIKE '%${v}%'`);
    parts.push(`ROADNAME2 LIKE '%${v}%'`);
  }
  return parts.join(' OR ');
}

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature): BlmSegment | null {
  const attrs = f.attributes ?? {};
  const roadName = attrString(attrs, 'ROADNAME');
  if (!roadName) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    roadName,
    roadName2: attrString(attrs, 'ROADNAME2'),
    blmRdNum: attrString(attrs, 'BLM_RD_NUM'),
    usfsRdNum: attrString(attrs, 'USFS_RD_NUM'),
    countyRdNum: attrString(attrs, 'CNTY_RD_NUM'),
    paths: paths.filter((p) => Array.isArray(p) && p.length >= 2),
  };
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const ac = new AbortController();
  const handle = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: {
        'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: ac.signal,
    });
  } finally {
    clearTimeout(handle);
  }
}

// Soft-fail by design: if BLM is unreachable, slow, or returns an error
// payload, log and return []. The intersection cascade should still try
// DNR alongside this, and a flaky external service must never break the
// whole search.
export async function fetchBlmRoadSegments(
  name: string,
  bbox?: BBox,
): Promise<BlmSegment[]> {
  const trimmed = name.trim();
  if (!trimmed) return [];

  const where = `(${buildRoadNameClause(trimmed)})`;
  const segments: BlmSegment[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields: 'ROADNAME,ROADNAME2,BLM_RD_NUM,USFS_RD_NUM,CNTY_RD_NUM',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
      resultOffset: String(page * PAGE_SIZE),
      resultRecordCount: String(PAGE_SIZE),
    });
    if (bbox) {
      params.set(
        'geometry',
        `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`,
      );
      params.set('geometryType', 'esriGeometryEnvelope');
      params.set('inSR', '4326');
      params.set('spatialRel', 'esriSpatialRelIntersects');
    }
    const url = `${BLM_URL}?${params.toString()}`;
    try {
      const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
      if (!res.ok) {
        console.log(`[blm-gtrn] HTTP ${res.status} for "${trimmed}", soft-failing`);
        return segments;
      }
      const data = (await res.json()) as ArcgisResponse;
      if (data.error) {
        console.log(
          `[blm-gtrn] error for "${trimmed}": ${data.error.message ?? data.error.code ?? 'unknown'}`,
        );
        return segments;
      }
      const features = data.features ?? [];
      for (const f of features) {
        const seg = featureToSegment(f);
        if (seg) segments.push(seg);
      }
      if (!data.exceededTransferLimit) break;
    } catch (err) {
      const name = (err as { name?: string }).name;
      const msg = name === 'AbortError' ? 'timeout' : (err as Error).message;
      console.log(`[blm-gtrn] fetch failed for "${trimmed}": ${msg}`);
      return segments;
    }
  }

  return segments;
}

export function blmSegmentToGeoJSONLineStrings(
  segment: BlmSegment,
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
          name2: segment.roadName2,
        }),
      );
    }
  }
  return out;
}
