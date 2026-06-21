// USGS National Map (TNM) Transportation ArcGIS REST client. The TNM mapserver
// publishes road geometry derived from Census TIGER/Line plus U.S. Forest
// Service feeds — useful fill for rural roads BLM/DNR don't cover (federal
// inholdings, ranch access spurs, county-route segments that LAPR thins
// out). Pattern mirrors `blm-gtrn.ts` / `wa-dnr.ts`: page through LIKE
// queries on the `name` field, soft-fail on network or service errors.
//
// We query three road layers — Secondary Highways (30), Local Connecting
// Roads (31), Local Roads (32) — and union the results. Each layer covers a
// different functional class; together they span the rural WA road network.
// The `stco_fipscode` attribute is state+county FIPS, so we restrict every
// query to `LIKE '53%'` (WA) to avoid pulling the entire national index for
// a common name.

import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { normalizeRoadName } from './road-name-variants';
import type { BBox } from './county-bboxes';

const TNM_BASE =
  'https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer';
const TNM_LAYERS = [30, 31, 32];
const WA_FIPS_PREFIX = '53';

const PAGE_SIZE = 1000;
const MAX_PAGES = 3;
const FETCH_TIMEOUT_MS = 8000;

export type UsgsTnmSegment = {
  roadName: string;
  fipsCode: string | null;
  layerId: number;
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
  return escaped.map((v) => `name LIKE '%${v}%'`).join(' OR ');
}

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature, layerId: number): UsgsTnmSegment | null {
  const attrs = f.attributes ?? {};
  const roadName = attrString(attrs, 'name');
  if (!roadName) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    roadName,
    fipsCode: attrString(attrs, 'stco_fipscode'),
    layerId,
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

async function queryLayer(
  layerId: number,
  name: string,
  bbox: BBox | undefined,
): Promise<UsgsTnmSegment[]> {
  const where = `(${buildRoadNameClause(name)}) AND stco_fipscode LIKE '${WA_FIPS_PREFIX}%'`;
  const segments: UsgsTnmSegment[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields: 'name,stco_fipscode',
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
    const url = `${TNM_BASE}/${layerId}/query?${params.toString()}`;
    try {
      const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
      if (!res.ok) {
        console.log(
          `[usgs-tnm] layer ${layerId} HTTP ${res.status} for "${name}", soft-failing`,
        );
        return segments;
      }
      const data = (await res.json()) as ArcgisResponse;
      if (data.error) {
        console.log(
          `[usgs-tnm] layer ${layerId} error for "${name}": ${data.error.message ?? data.error.code ?? 'unknown'}`,
        );
        return segments;
      }
      for (const f of data.features ?? []) {
        const seg = featureToSegment(f, layerId);
        if (seg) segments.push(seg);
      }
      if (!data.exceededTransferLimit) break;
    } catch (err) {
      const errName = (err as { name?: string }).name;
      const msg = errName === 'AbortError' ? 'timeout' : (err as Error).message;
      console.log(`[usgs-tnm] layer ${layerId} fetch failed for "${name}": ${msg}`);
      return segments;
    }
  }
  return segments;
}

// Soft-fail by design: a single slow or erroring TNM layer should not break
// the whole cascade. Layers are queried in parallel; whichever return get
// unioned. An empty union means "TNM has nothing for this name in WA," which
// is a normal outcome the next stage handles.
export async function fetchUsgsTnmRoadSegments(
  name: string,
  bbox?: BBox,
): Promise<UsgsTnmSegment[]> {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const results = await Promise.all(
    TNM_LAYERS.map((id) => queryLayer(id, trimmed, bbox)),
  );
  return results.flat();
}

export function usgsTnmSegmentToGeoJSONLineStrings(
  segment: UsgsTnmSegment,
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
          fips: segment.fipsCode,
        }),
      );
    }
  }
  return out;
}
