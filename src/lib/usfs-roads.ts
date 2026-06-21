// US Forest Service "Road Basic" (National Forest System Roads) ArcGIS REST
// client. Covers NFS road segments — the named/numbered forest roads that
// LAPR misses entirely and BLM only sees on BLM-managed parcels. Pattern
// mirrors `blm-gtrn.ts` / `wa-dnr.ts`: page through LIKE queries on the
// `name` field, soft-fail on network or service errors.
//
// `name` (lowercase) is the road name. `id` is the FS road number which
// users sometimes type instead (e.g. "FR 25", "Road 25"). We OR both into
// the WHERE clause so a numeric input still matches. The USFS server can
// be slow on broad national queries — the 8-second soft-fail and bbox
// filter (when provided) keep this from stalling the cascade.

import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { normalizeRoadName } from './road-name-variants';
import type { BBox } from './county-bboxes';

const USFS_URL =
  'https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_RoadBasic_01/MapServer/0/query';

const PAGE_SIZE = 1000;
const MAX_PAGES = 3;
const FETCH_TIMEOUT_MS = 8000;

export type UsfsSegment = {
  roadName: string;
  roadId: string | null;
  jurisdiction: string | null;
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
    parts.push(`name LIKE '%${v}%'`);
    parts.push(`id LIKE '%${v}%'`);
  }
  return parts.join(' OR ');
}

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature): UsfsSegment | null {
  const attrs = f.attributes ?? {};
  const roadName = attrString(attrs, 'name') ?? attrString(attrs, 'id');
  if (!roadName) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    roadName,
    roadId: attrString(attrs, 'id'),
    jurisdiction: attrString(attrs, 'jurisdiction'),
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

// Soft-fail by design — see comment in blm-gtrn.ts for rationale. The USFS
// MapServer in particular has been observed to time out on broad name
// queries; the 8s ceiling here keeps the cascade moving.
export async function fetchUsfsRoadSegments(
  name: string,
  bbox?: BBox,
): Promise<UsfsSegment[]> {
  const trimmed = name.trim();
  if (!trimmed) return [];

  const where = `(${buildRoadNameClause(trimmed)})`;
  const segments: UsfsSegment[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields: 'name,id,jurisdiction',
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
    const url = `${USFS_URL}?${params.toString()}`;
    try {
      const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
      if (!res.ok) {
        console.log(`[usfs-roads] HTTP ${res.status} for "${trimmed}", soft-failing`);
        return segments;
      }
      const data = (await res.json()) as ArcgisResponse;
      if (data.error) {
        console.log(
          `[usfs-roads] error for "${trimmed}": ${data.error.message ?? data.error.code ?? 'unknown'}`,
        );
        return segments;
      }
      for (const f of data.features ?? []) {
        const seg = featureToSegment(f);
        if (seg) segments.push(seg);
      }
      if (!data.exceededTransferLimit) break;
    } catch (err) {
      const errName = (err as { name?: string }).name;
      const msg = errName === 'AbortError' ? 'timeout' : (err as Error).message;
      console.log(`[usfs-roads] fetch failed for "${trimmed}": ${msg}`);
      return segments;
    }
  }

  return segments;
}

export function usfsSegmentToGeoJSONLineStrings(
  segment: UsfsSegment,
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
          id: segment.roadId,
        }),
      );
    }
  }
  return out;
}
