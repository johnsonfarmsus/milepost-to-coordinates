// WSDOT State Routes ArcGIS REST client.
//
// The StateRoutes MapServer holds authoritative geometry for every WA state
// route, US route in WA (which carry a state route number too — US 2 is SR
// 002), and interstate (I-5 is SR 005). LAPR explicitly excludes these
// routes, so without this source the cascade has no way to find any
// intersection where one of the roads is a state highway.
//
// Layer 0 = "State Routes Increase". Numbers are zero-padded to 3 chars in
// `StateRouteNumber`. `RelRouteType=''` selects the mainline (excluding
// spurs, ramps, couplets, etc.). Geometry comes back as ArcGIS polyline
// `paths` — same shape as LAPR, so callers can convert via the same helper.

import { lineString } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';

const STATE_ROUTES_URL =
  'https://data.wsdot.wa.gov/arcgis/rest/services/Shared/StateRoutes/MapServer/0/query';

const PAGE_SIZE = 1000;
const MAX_PAGES = 5;

export type StateRouteSegment = {
  routeNumber: string;
  display: string;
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

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const v = attrs[key];
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function featureToSegment(f: ArcgisFeature): StateRouteSegment | null {
  const attrs = f.attributes ?? {};
  const routeNumber = attrString(attrs, 'StateRouteNumber');
  if (!routeNumber) return null;
  const paths = f.geometry?.paths ?? [];
  return {
    routeNumber,
    display: attrString(attrs, 'DISPLAY') ?? routeNumber,
    paths: paths.filter((p) => Array.isArray(p) && p.length >= 2),
  };
}

// Fetch mainline geometry for a route by its number. Accepts "174", "5",
// "002" — everything is normalized to the 3-char zero-padded form WSDOT
// stores. Returns [] for empty/non-numeric input rather than throwing.
export async function fetchStateRouteGeometry(
  routeNumber: string,
): Promise<StateRouteSegment[]> {
  const digits = routeNumber.replace(/\D/g, '');
  if (!digits) return [];
  const padded = digits.padStart(3, '0');

  const where = `StateRouteNumber = '${padded}' AND RelRouteType = ''`;
  const segments: StateRouteSegment[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      where,
      outFields: 'StateRouteNumber,DISPLAY,RouteID',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
      resultOffset: String(page * PAGE_SIZE),
      resultRecordCount: String(PAGE_SIZE),
    });
    const url = `${STATE_ROUTES_URL}?${params.toString()}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`WSDOT StateRoutes error: ${res.status}`);
    }
    const data = (await res.json()) as ArcgisResponse;
    if (data.error) {
      throw new Error(
        `WSDOT StateRoutes error: ${data.error.message ?? data.error.code ?? 'unknown'}`,
      );
    }
    for (const f of data.features ?? []) {
      const seg = featureToSegment(f);
      if (seg) segments.push(seg);
    }
    if (!data.exceededTransferLimit) break;
  }

  return segments;
}

export function stateRouteToGeoJSONLineStrings(
  segment: StateRouteSegment,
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
          routeNumber: segment.routeNumber,
          display: segment.display,
        }),
      );
    }
  }
  return out;
}
