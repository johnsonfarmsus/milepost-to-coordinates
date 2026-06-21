// Washington DNR Forest Practices roads ArcGIS REST client. The DNR layer
// covers state-managed forest roads and the public/private roads that
// cross DNR lands — heavy fill for the rural network where LAPR thins out
// and OSM has nothing. Pattern mirrors `blm-gtrn.ts`: page through
// `LIKE`-clause WHERE queries, soft-fail on network or service errors so
// the cascade can fall back to other sources.
//
// `ROAD_NM` is the primary name (50 char limit). `ROAD_NO` is a separate
// road-number field that some users will type instead. We OR both into
// the WHERE clause so a numeric input still matches.

import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { normalizeRoadName } from './road-name-variants';
import type { BBox } from './county-bboxes';

const DNR_URL =
  'https://gis.dnr.wa.gov/site2/rest/services/Public_Forest_Practices/WADNR_PUBLIC_FP_Trans/MapServer/2/query';

const PAGE_SIZE = 1000;
const MAX_PAGES = 5;
const FETCH_TIMEOUT_MS = 8000;

export type DnrSegment = {
  roadName: string;
  roadNo: string | null;
  control: string | null;
  status: string | null;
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
    parts.push(`ROAD_NM LIKE '%${v}%'`);
    parts.push(`ROAD_NO LIKE '%${v}%'`);
  }
  return parts.join(' OR ');
}

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature): DnrSegment | null {
  const attrs = f.attributes ?? {};
  const roadName = attrString(attrs, 'ROAD_NM');
  if (!roadName) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    roadName,
    roadNo: attrString(attrs, 'ROAD_NO'),
    control: attrString(attrs, 'CONTROL'),
    status: attrString(attrs, 'STATUS'),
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

// Soft-fail by design — see comment in blm-gtrn.ts for rationale.
export async function fetchDnrRoadSegments(
  name: string,
  bbox?: BBox,
): Promise<DnrSegment[]> {
  const trimmed = name.trim();
  if (!trimmed) return [];

  const where = `(${buildRoadNameClause(trimmed)})`;
  const segments: DnrSegment[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields: 'ROAD_NM,ROAD_NO,CONTROL,STATUS',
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
    const url = `${DNR_URL}?${params.toString()}`;
    try {
      const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
      if (!res.ok) {
        console.log(`[wa-dnr] HTTP ${res.status} for "${trimmed}", soft-failing`);
        return segments;
      }
      const data = (await res.json()) as ArcgisResponse;
      if (data.error) {
        console.log(
          `[wa-dnr] error for "${trimmed}": ${data.error.message ?? data.error.code ?? 'unknown'}`,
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
      console.log(`[wa-dnr] fetch failed for "${trimmed}": ${msg}`);
      return segments;
    }
  }

  return segments;
}

// DNR features may carry [lon, lat, z] vertices (the layer has hasZ:true).
// Taking pt[0]/pt[1] drops z silently, which is what we want — turf
// intersection works in 2D and z would only confuse it.
export function dnrSegmentToGeoJSONLineStrings(
  segment: DnrSegment,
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
          number: segment.roadNo,
        }),
      );
    }
  }
  return out;
}
