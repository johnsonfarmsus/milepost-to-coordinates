import { NextRequest, NextResponse } from 'next/server';
import lineIntersect from '@turf/line-intersect';
import { lineString, featureCollection } from '@turf/helpers';
import type { Feature, LineString } from 'geojson';
import { extractCounty, reorderByCountyPriority } from '@/lib/county-priority';
import {
  HOME_COUNTY_FIPS,
  BORDERING_COUNTY_FIPS,
  fipsToCountyName,
} from '@/lib/wa-counties';
import {
  fetchRoadSegments,
  convertToGeoJSONLineStrings,
  findIntersections,
  dominantCountyFips,
  type LaprSegment,
} from '@/lib/wsdot-lapr';
import {
  fetchStateRouteGeometry,
  stateRouteToGeoJSONLineStrings,
} from '@/lib/wsdot-routes';
import {
  fetchBlmRoadSegments,
  blmSegmentToGeoJSONLineStrings,
} from '@/lib/blm-gtrn';
import {
  fetchDnrRoadSegments,
  dnrSegmentToGeoJSONLineStrings,
} from '@/lib/wa-dnr';
import {
  fetchUsgsTnmRoadSegments,
  usgsTnmSegmentToGeoJSONLineStrings,
} from '@/lib/usgs-tnm';
import {
  fetchUsfsRoadSegments,
  usfsSegmentToGeoJSONLineStrings,
} from '@/lib/usfs-roads';
import {
  LINCOLN_BBOX,
  BORDERING_BBOX,
  isPointInBBox,
  type BBox as CountyBBox,
} from '@/lib/county-bboxes';
import {
  detectRouteReference,
  normalizeRoadName,
  variantPattern,
  nameMatchesAnyVariant,
  type RouteRef,
} from '@/lib/road-name-variants';

// Cascading intersection search (Lincoln-first by design):
//   1. WSDOT LAPR, Lincoln County
//   2. BLM GTRN + WA DNR, Lincoln-County bbox
//   3. WSDOT LAPR, bordering counties
//   4. BLM GTRN + WA DNR, bordering-county bbox
//   5. USGS TNM + USFS Roads — federal datasets, statewide (no county
//      filter); fills gaps for inholdings and FS roads BLM/DNR don't see
//   6. WSDOT State Routes — only if at least one road parses as a route ref
//   7. Overpass (OSM)
//   8. WSDOT LAPR, statewide (rural fallback before address index)
//   9. Nominatim address index
//   10. Google Maps Geocoding — only if GOOGLE_MAPS_API_KEY is configured;
//       silently skipped otherwise
//
// Agency stages (2, 4, 5) fill the gap LAPR leaves on federal/state-land
// roads — BLM-managed two-tracks, DNR forest roads, USFS road system,
// TIGER-derived local roads. They soft-fail if the upstream service errors
// or times out so the cascade still advances; one source missing must
// never break the whole search.

export const dynamic = 'force-dynamic';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org/search';
const WA_VIEWBOX = '-125.0,49.1,-116.7,45.4';
const WA_BBOX = { south: 45.4, west: -125.0, north: 49.1, east: -116.7 };
// Approximate centroid of Lincoln County (near Davenport). Used as the
// distance-sort origin when no locality is provided so results favor home
// over the WA midpoint (which sits near Wenatchee).
const HOME_CENTER = { lat: 47.65, lon: -118.45 };

type BBox = CountyBBox;

type Source =
  | 'wsdot-lapr'
  | 'state-route'
  | 'agency'
  | 'usgs-usfs'
  | 'overpass'
  | 'nominatim'
  | 'google-maps';

type Intersection = {
  latitude: number;
  longitude: number;
  roadA: string;
  roadB: string;
  displayName: string;
  source: Source;
  county: string | null;
  dataSource: string;
};

function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000;
  const x = ((bLon - aLon) * Math.PI) / 180 * Math.cos(((aLat + bLat) / 2) * Math.PI / 180);
  const y = ((bLat - aLat) * Math.PI) / 180;
  return Math.sqrt(x * x + y * y) * R;
}

function dedupeIntersections(
  pts: Array<{ lat: number; lon: number }>,
  thresholdMeters = 50,
): Array<{ lat: number; lon: number }> {
  const out: Array<{ lat: number; lon: number }> = [];
  for (const p of pts) {
    let dup = false;
    for (const q of out) {
      if (distanceMeters(p.lat, p.lon, q.lat, q.lon) < thresholdMeters) {
        dup = true;
        break;
      }
    }
    if (!dup) out.push(p);
  }
  return out;
}

async function geocodeLocality(locality: string): Promise<{ lat: number; lon: number } | null> {
  const params = new URLSearchParams({
    format: 'json',
    q: locality,
    limit: '1',
    countrycodes: 'us',
    viewbox: WA_VIEWBOX,
    bounded: '1',
  });
  const res = await fetch(`${NOMINATIM_BASE}?${params.toString()}`, {
    headers: {
      'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const arr = (await res.json()) as Array<Record<string, unknown>>;
  if (!arr.length) return null;
  const lat = parseFloat(String(arr[0].lat));
  const lon = parseFloat(String(arr[0].lon));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

function bboxAround(lat: number, lon: number, kmRadius = 25): BBox {
  const latDelta = kmRadius / 111;
  const lonDelta = kmRadius / (111 * Math.cos((lat * Math.PI) / 180));
  return {
    south: Math.max(WA_BBOX.south, lat - latDelta),
    north: Math.min(WA_BBOX.north, lat + latDelta),
    west: Math.max(WA_BBOX.west, lon - lonDelta),
    east: Math.min(WA_BBOX.east, lon + lonDelta),
  };
}

// ---- WSDOT LAPR cascading search -----------------------------------------

type WsdotStageResult = {
  results: Intersection[];
  segmentsA: LaprSegment[];
  segmentsB: LaprSegment[];
};

// For each LAPR-found intersection, label it with the FIPS code of whichever
// segment (across both road queries) passes closest to the point. A single
// county is the common case, but rural roads occasionally span a county line
// and we want the dispatcher to see which side they're on.
function countyForPoint(
  point: { lat: number; lon: number },
  segments: LaprSegment[],
): string | null {
  let bestFips: string | null = null;
  let bestDist = Infinity;
  for (const seg of segments) {
    if (!seg.countyFips) continue;
    for (const path of seg.paths) {
      for (const pt of path) {
        const lon = Number(pt[0]);
        const lat = Number(pt[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        const d = distanceMeters(point.lat, point.lon, lat, lon);
        if (d < bestDist) {
          bestDist = d;
          bestFips = seg.countyFips;
        }
      }
    }
  }
  return bestFips;
}

async function wsdotIntersectionStage(
  roadA: string,
  roadB: string,
  countyFips: string | string[] | undefined,
  locality: string | undefined,
  center: { lat: number; lon: number },
): Promise<WsdotStageResult> {
  const [segmentsA, segmentsB] = await Promise.all([
    fetchRoadSegments(roadA, countyFips),
    fetchRoadSegments(roadB, countyFips),
  ]);
  if (!segmentsA.length || !segmentsB.length) {
    return { results: [], segmentsA, segmentsB };
  }
  const linesA = segmentsA.flatMap(convertToGeoJSONLineStrings);
  const linesB = segmentsB.flatMap(convertToGeoJSONLineStrings);
  const points = findIntersections(linesA, linesB, 50);
  if (!points.length) {
    return { results: [], segmentsA, segmentsB };
  }
  const combinedSegs = [...segmentsA, ...segmentsB];
  points.sort((p, q) => {
    const dp = distanceMeters(center.lat, center.lon, p.lat, p.lon);
    const dq = distanceMeters(center.lat, center.lon, q.lat, q.lon);
    return dp - dq;
  });
  const results: Intersection[] = points.map((p) => {
    const fips = countyForPoint(p, combinedSegs) ?? dominantCountyFips(combinedSegs);
    const county = fipsToCountyName(fips);
    return {
      latitude: p.lat,
      longitude: p.lon,
      roadA,
      roadB,
      displayName: `${roadA} & ${roadB}${county ? `, ${county} County, WA` : locality ? `, ${locality}` : ''}`,
      source: 'wsdot-lapr',
      county,
      dataSource: 'WSDOT LAPR',
    };
  });
  return { results, segmentsA, segmentsB };
}

// ---- WSDOT State Routes × LAPR (Stage 3.5) ------------------------------

// Fetch the right geometry source for one side of an intersection: the
// state-route layer if the user typed a route reference, otherwise LAPR.
async function fetchSideSegments(
  road: string,
  ref: RouteRef | null,
): Promise<{
  lines: Feature<LineString>[];
  laprSegments: LaprSegment[];
}> {
  if (ref) {
    const routeSegs = await fetchStateRouteGeometry(ref.number);
    const lines = routeSegs.flatMap(stateRouteToGeoJSONLineStrings);
    return { lines, laprSegments: [] };
  }
  const laprSegs = await fetchRoadSegments(road);
  const lines = laprSegs.flatMap(convertToGeoJSONLineStrings);
  return { lines, laprSegments: laprSegs };
}

function describeKind(kind: RouteRef['kind']): string {
  return kind === 'interstate' ? 'Interstate' : kind === 'us' ? 'US Route' : 'State Route';
}

async function wsdotStateRouteStage(
  roadA: string,
  roadB: string,
  refA: RouteRef | null,
  refB: RouteRef | null,
  locality: string | undefined,
  center: { lat: number; lon: number },
): Promise<{ results: Intersection[] }> {
  const [sideA, sideB] = await Promise.all([
    fetchSideSegments(roadA, refA),
    fetchSideSegments(roadB, refB),
  ]);
  if (!sideA.lines.length || !sideB.lines.length) return { results: [] };

  const points = findIntersections(sideA.lines, sideB.lines, 50);
  if (!points.length) return { results: [] };

  // County labeling: only the LAPR side carries county info. If both sides
  // are state routes we leave county null — point-in-polygon against the
  // WSDOT county boundaries layer would work but adds a third round-trip
  // we don't need to ship for v1.
  const laprSegs = [...sideA.laprSegments, ...sideB.laprSegments];

  points.sort((p, q) => {
    const dp = distanceMeters(center.lat, center.lon, p.lat, p.lon);
    const dq = distanceMeters(center.lat, center.lon, q.lat, q.lon);
    return dp - dq;
  });

  const refKindLabel =
    refA && refB
      ? `${describeKind(refA.kind)} × ${describeKind(refB.kind)}`
      : `${describeKind((refA ?? refB)!.kind)} × Local Road`;

  const results: Intersection[] = points.map((p) => {
    const fips = laprSegs.length
      ? countyForPoint(p, laprSegs) ?? dominantCountyFips(laprSegs)
      : null;
    const county = fipsToCountyName(fips);
    return {
      latitude: p.lat,
      longitude: p.lon,
      roadA,
      roadB,
      displayName: `${roadA} & ${roadB}${county ? `, ${county} County, WA` : locality ? `, ${locality}` : ''}`,
      source: 'state-route',
      county,
      dataSource: `WSDOT State Routes (${refKindLabel})`,
    };
  });
  return { results };
}

// ---- BLM GTRN + WA DNR agency stage --------------------------------------

// Query BLM and DNR for both road names in parallel, intersect anything
// that comes back, and tag results with whichever broad-bbox the caller
// is searching against. County labeling is bbox-based — these agencies
// don't expose a county FIPS attribute the way LAPR does, and we'd need
// a separate boundary lookup to do better. Sufficient for v1: if the
// point falls inside LINCOLN_BBOX, call it "Lincoln"; otherwise leave
// county null and let the bordering-bbox stage handle the rest.
async function agencyIntersectionStage(
  roadA: string,
  roadB: string,
  bbox: BBox,
  locality: string | undefined,
  center: { lat: number; lon: number },
  stageLabel: string,
): Promise<{ results: Intersection[] }> {
  const [blmA, blmB, dnrA, dnrB] = await Promise.all([
    fetchBlmRoadSegments(roadA, bbox),
    fetchBlmRoadSegments(roadB, bbox),
    fetchDnrRoadSegments(roadA, bbox),
    fetchDnrRoadSegments(roadB, bbox),
  ]);

  const linesA: Feature<LineString>[] = [
    ...blmA.flatMap(blmSegmentToGeoJSONLineStrings),
    ...dnrA.flatMap(dnrSegmentToGeoJSONLineStrings),
  ];
  const linesB: Feature<LineString>[] = [
    ...blmB.flatMap(blmSegmentToGeoJSONLineStrings),
    ...dnrB.flatMap(dnrSegmentToGeoJSONLineStrings),
  ];

  console.log(
    `[intersections] agency "${stageLabel}": BLM A=${blmA.length} B=${blmB.length} ` +
      `DNR A=${dnrA.length} B=${dnrB.length} → lines A=${linesA.length} B=${linesB.length}`,
  );

  if (!linesA.length || !linesB.length) return { results: [] };

  const points = findIntersections(linesA, linesB, 50);
  if (!points.length) return { results: [] };

  points.sort((p, q) => {
    const dp = distanceMeters(center.lat, center.lon, p.lat, p.lon);
    const dq = distanceMeters(center.lat, center.lon, q.lat, q.lon);
    return dp - dq;
  });

  const results: Intersection[] = points.map((p) => {
    const county = isPointInBBox(p.lat, p.lon, LINCOLN_BBOX) ? 'Lincoln' : null;
    return {
      latitude: p.lat,
      longitude: p.lon,
      roadA,
      roadB,
      displayName: `${roadA} & ${roadB}${county ? `, ${county} County, WA` : locality ? `, ${locality}` : ''}`,
      source: 'agency',
      county,
      dataSource: `BLM/DNR (${stageLabel})`,
    };
  });
  return { results };
}

// ---- USGS TNM + USFS federal road stage ----------------------------------

// Query USGS National Map (TIGER-derived road feature layers) and USFS
// National Forest System Roads in parallel, intersect anything that comes
// back. Both are national datasets; we restrict USGS by WA FIPS prefix
// inside the client and rely on the broad-bbox bound here for USFS. No
// county labeling — neither source carries a county FIPS attribute we can
// use without an extra lookup. Like the BLM/DNR stage, this soft-fails per
// source so a flaky upstream can't sink the whole search.
async function usgsUsfsIntersectionStage(
  roadA: string,
  roadB: string,
  bbox: BBox,
  locality: string | undefined,
  center: { lat: number; lon: number },
): Promise<{ results: Intersection[] }> {
  const [tnmA, tnmB, usfsA, usfsB] = await Promise.all([
    fetchUsgsTnmRoadSegments(roadA, bbox),
    fetchUsgsTnmRoadSegments(roadB, bbox),
    fetchUsfsRoadSegments(roadA, bbox),
    fetchUsfsRoadSegments(roadB, bbox),
  ]);

  const linesA: Feature<LineString>[] = [
    ...tnmA.flatMap(usgsTnmSegmentToGeoJSONLineStrings),
    ...usfsA.flatMap(usfsSegmentToGeoJSONLineStrings),
  ];
  const linesB: Feature<LineString>[] = [
    ...tnmB.flatMap(usgsTnmSegmentToGeoJSONLineStrings),
    ...usfsB.flatMap(usfsSegmentToGeoJSONLineStrings),
  ];

  console.log(
    `[intersections] USGS/USFS: TNM A=${tnmA.length} B=${tnmB.length} ` +
      `USFS A=${usfsA.length} B=${usfsB.length} → lines A=${linesA.length} B=${linesB.length}`,
  );

  if (!linesA.length || !linesB.length) return { results: [] };

  const points = findIntersections(linesA, linesB, 50);
  if (!points.length) return { results: [] };

  points.sort((p, q) => {
    const dp = distanceMeters(center.lat, center.lon, p.lat, p.lon);
    const dq = distanceMeters(center.lat, center.lon, q.lat, q.lon);
    return dp - dq;
  });

  const results: Intersection[] = points.map((p) => {
    const county = isPointInBBox(p.lat, p.lon, LINCOLN_BBOX) ? 'Lincoln' : null;
    return {
      latitude: p.lat,
      longitude: p.lon,
      roadA,
      roadB,
      displayName: `${roadA} & ${roadB}${county ? `, ${county} County, WA` : locality ? `, ${locality}` : ''}`,
      source: 'usgs-usfs',
      county,
      dataSource: 'USGS TNM / USFS',
    };
  });
  return { results };
}

// ---- Google Maps geocoding (opt-in) --------------------------------------

// Last-resort stage when every open dataset misses. Quietly skipped when
// `GOOGLE_MAPS_API_KEY` is unset so deploys without a key don't surface
// confusing "missing API key" errors to dispatchers. Returns at most one
// result; Google's geocoder already filters to the most likely intersection.
async function googleMapsIntersection(
  roadA: string,
  roadB: string,
  locality: string | undefined,
): Promise<Intersection[]> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return [];

  const address = `${roadA} and ${roadB}${locality ? `, ${locality}` : ''}`;
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${encodeURIComponent(key)}`;

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
        Accept: 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      console.log(`[google-maps] HTTP ${res.status}, soft-failing`);
      return [];
    }
    const data = (await res.json()) as {
      status?: string;
      results?: Array<{
        geometry?: { location?: { lat?: number; lng?: number } };
        formatted_address?: string;
        address_components?: Array<{
          types?: string[];
          long_name?: string;
          short_name?: string;
        }>;
      }>;
    };
    if (data.status !== 'OK' || !data.results?.length) return [];

    const top = data.results[0];
    const loc = top.geometry?.location;
    const lat = loc?.lat;
    const lon = loc?.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];

    let county: string | null = null;
    for (const c of top.address_components ?? []) {
      if (c.types?.includes('administrative_area_level_2')) {
        const long = c.long_name ?? '';
        county = long.replace(/\s+County$/i, '').trim() || null;
        break;
      }
    }

    return [
      {
        latitude: lat as number,
        longitude: lon as number,
        roadA,
        roadB,
        displayName:
          top.formatted_address ?? `${roadA} & ${roadB}${locality ? `, ${locality}` : ''}`,
        source: 'google-maps',
        county,
        dataSource: 'Google Maps',
      },
    ];
  } catch (err) {
    const msg = (err as Error).message;
    console.log(`[google-maps] fetch failed: ${msg}`);
    return [];
  }
}

// ---- Overpass (OSM) fallback ---------------------------------------------

function buildOverpassQuery(roadA: string, roadB: string, bbox: BBox): string {
  const a = variantPattern(roadA);
  const b = variantPattern(roadB);
  const box = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
  return `[out:json][timeout:35];
(
  way["highway"]["name"~"${a}",i](${box});
  way["highway"]["ref"~"${a}",i](${box});
  way["highway"]["alt_name"~"${a}",i](${box});
  way["highway"]["old_name"~"${a}",i](${box});
  way["highway"]["loc_name"~"${a}",i](${box});
  way["highway"]["official_name"~"${a}",i](${box});
  way["highway"]["short_name"~"${a}",i](${box});
)->.a;
(
  way["highway"]["name"~"${b}",i](${box});
  way["highway"]["ref"~"${b}",i](${box});
  way["highway"]["alt_name"~"${b}",i](${box});
  way["highway"]["old_name"~"${b}",i](${box});
  way["highway"]["loc_name"~"${b}",i](${box});
  way["highway"]["official_name"~"${b}",i](${box});
  way["highway"]["short_name"~"${b}",i](${box});
)->.b;
(.a; .b;);
out body;
>;
out skel qt;`;
}

type OverpassNode = { type: 'node'; id: number; lat: number; lon: number };
type OverpassWay = {
  type: 'way';
  id: number;
  nodes: number[];
  tags?: Record<string, string>;
};
type OverpassElement = OverpassNode | OverpassWay;

type LineMeta = {
  feature: Feature<LineString>;
  name: string;
  ref: string;
  id: number;
};

function buildLines(
  elements: OverpassElement[],
  roadPattern: RegExp,
  otherPattern: RegExp,
): LineMeta[] {
  const nodes = new Map<number, [number, number]>();
  for (const el of elements) {
    if (el.type === 'node') nodes.set(el.id, [el.lon, el.lat]);
  }
  const lines: LineMeta[] = [];
  for (const el of elements) {
    if (el.type !== 'way') continue;
    const tags = el.tags ?? {};
    const ref = tags.ref ?? '';
    const allNames = [
      tags.name,
      tags.alt_name,
      tags.old_name,
      tags.loc_name,
      tags.official_name,
      tags.short_name,
    ].filter((s): s is string => !!s);
    const combinedName = allNames.join(' / ');
    const matchesRoad =
      allNames.some((n) => roadPattern.test(n)) || roadPattern.test(ref);
    if (!matchesRoad) continue;
    const matchesOther =
      allNames.some((n) => otherPattern.test(n)) || otherPattern.test(ref);
    if (matchesOther) continue;
    const coords: [number, number][] = [];
    for (const nid of el.nodes) {
      const c = nodes.get(nid);
      if (c) coords.push(c);
    }
    if (coords.length >= 2) {
      lines.push({
        feature: lineString(coords, { name: combinedName || ref }),
        name: combinedName,
        ref,
        id: el.id,
      });
    }
  }
  return lines;
}

function waysNearPoint(
  point: { lat: number; lon: number },
  elements: OverpassElement[],
  thresholdMeters: number,
): Array<{ name: string; ref: string; id: number }> {
  const nodes = new Map<number, [number, number]>();
  for (const el of elements) {
    if (el.type === 'node') nodes.set(el.id, [el.lon, el.lat]);
  }
  const out: Array<{ name: string; ref: string; id: number }> = [];
  for (const el of elements) {
    if (el.type !== 'way') continue;
    let near = false;
    for (const nid of el.nodes) {
      const c = nodes.get(nid);
      if (!c) continue;
      const [lon, lat] = c;
      if (distanceMeters(point.lat, point.lon, lat, lon) <= thresholdMeters) {
        near = true;
        break;
      }
    }
    if (near) {
      const t = el.tags ?? {};
      const combined = [
        t.name,
        t.alt_name,
        t.old_name,
        t.loc_name,
        t.official_name,
        t.short_name,
      ]
        .filter((s): s is string => !!s)
        .join(' / ');
      out.push({
        name: combined,
        ref: t.ref ?? '',
        id: el.id,
      });
    }
  }
  return out;
}

type OverpassStageResult = {
  results: Intersection[];
  missingA: boolean;
  missingB: boolean;
};

async function overpassIntersection(
  roadA: string,
  roadB: string,
  locality: string | undefined,
  bbox: BBox,
  center: { lat: number; lon: number },
): Promise<OverpassStageResult> {
  const query = buildOverpassQuery(roadA, roadB, bbox);
  const op = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
    },
    body: `data=${encodeURIComponent(query)}`,
    cache: 'no-store',
  });
  if (!op.ok) {
    console.log(`[intersections] Overpass error ${op.status}, falling through`);
    return { results: [], missingA: true, missingB: true };
  }
  const opJson = (await op.json()) as { elements: OverpassElement[] };
  const elements = opJson.elements ?? [];

  const aPat = new RegExp(variantPattern(roadA), 'i');
  const bPat = new RegExp(variantPattern(roadB), 'i');
  const aLines = buildLines(elements, aPat, bPat);
  const bLines = buildLines(elements, bPat, aPat);

  console.log(
    `[intersections] Overpass returned ${elements.length} elements; ` +
      `${aLines.length} ways match "${roadA}", ${bLines.length} ways match "${roadB}"`,
  );

  const missingA = aLines.length === 0;
  const missingB = bLines.length === 0;
  if (missingA || missingB) {
    return { results: [], missingA, missingB };
  }

  const variantsA = normalizeRoadName(roadA);
  const variantsB = normalizeRoadName(roadB);

  const verifiedPoints: Array<{ lat: number; lon: number }> = [];

  for (const a of aLines) {
    for (const b of bLines) {
      const crossings = lineIntersect(
        featureCollection([a.feature]),
        featureCollection([b.feature]),
      );
      for (const f of crossings.features) {
        const [lon, lat] = f.geometry.coordinates as [number, number];
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const aNameOk =
          nameMatchesAnyVariant(a.name, variantsA) ||
          nameMatchesAnyVariant(a.ref, variantsA);
        const bNameOk =
          nameMatchesAnyVariant(b.name, variantsB) ||
          nameMatchesAnyVariant(b.ref, variantsB);
        if (!aNameOk || !bNameOk) continue;

        const nearby = waysNearPoint({ lat, lon }, elements, 50);
        const hasA = nearby.some(
          (w) =>
            nameMatchesAnyVariant(w.name, variantsA) ||
            nameMatchesAnyVariant(w.ref, variantsA),
        );
        const hasB = nearby.some(
          (w) =>
            nameMatchesAnyVariant(w.name, variantsB) ||
            nameMatchesAnyVariant(w.ref, variantsB),
        );
        if (!hasA || !hasB) continue;

        verifiedPoints.push({ lat, lon });
      }
    }
  }

  const unique = dedupeIntersections(verifiedPoints, 50);
  unique.sort((p, q) => {
    const dp = distanceMeters(center.lat, center.lon, p.lat, p.lon);
    const dq = distanceMeters(center.lat, center.lon, q.lat, q.lon);
    return dp - dq;
  });

  const results = unique.map((p) => ({
    latitude: p.lat,
    longitude: p.lon,
    roadA,
    roadB,
    displayName: `${roadA} & ${roadB}${locality ? `, ${locality}` : ''}`,
    source: 'overpass' as const,
    county: null,
    dataSource: 'OpenStreetMap',
  }));
  return { results, missingA: false, missingB: false };
}

// ---- Fuzzy "Did you mean?" ------------------------------------------------

// Standard O(n*m) DP. Handles null/empty by returning the other string's length.
function levenshtein(a: string, b: string): number {
  if (!a) return b ? b.length : 0;
  if (!b) return a.length;
  const m = a.length;
  const n = b.length;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost,
      );
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

// Lightweight tags-only Overpass query — no nodes, no geometry — to harvest
// the full vocabulary of road names inside the search bbox. Used only when
// the structured search failed; we don't want to pay the geometry cost on
// the happy path.
async function fetchAllRoadNames(bbox: BBox): Promise<string[]> {
  const box = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
  const query = `[out:json][timeout:25];way["highway"](${box});out tags;`;
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
    },
    body: `data=${encodeURIComponent(query)}`,
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { elements?: Array<{ tags?: Record<string, string> }> };
  const seen = new Map<string, string>(); // lowercased key → original case
  for (const el of data.elements ?? []) {
    const t = el.tags ?? {};
    for (const key of [
      'name',
      'ref',
      'alt_name',
      'old_name',
      'loc_name',
      'official_name',
      'short_name',
    ]) {
      const v = t[key];
      if (!v) continue;
      const trimmed = v.trim();
      if (!trimmed) continue;
      const lc = trimmed.toLowerCase();
      if (!seen.has(lc)) seen.set(lc, trimmed);
    }
  }
  return Array.from(seen.values());
}

// Strip a trailing road-type suffix so e.g. "oelschlager rd" vs "Oehlschlaeger
// Road" compare on their stems ("oelschlager" vs "oehlschlaeger") — otherwise
// the suffix mismatch alone eats two edits before we even start.
const ROAD_SUFFIX_RE =
  /\s+(road|rd|street|st|avenue|ave|drive|dr|lane|ln|highway|hwy|boulevard|blvd|court|ct|circle|cir|trail|trl|parkway|pkwy)\.?$/i;

function stripRoadSuffix(s: string): string {
  return s.trim().replace(ROAD_SUFFIX_RE, '').trim();
}

function findBestMatch(
  input: string,
  candidates: string[],
): { name: string; distance: number } | null {
  const stem = stripRoadSuffix(input).toLowerCase();
  if (!stem) return null;
  const threshold = stem.length > 8 ? 4 : stem.length >= 5 ? 2 : 1;
  let best: { name: string; distance: number } | null = null;
  for (const c of candidates) {
    const cStem = stripRoadSuffix(c).toLowerCase();
    if (!cStem) continue;
    const d = levenshtein(stem, cStem);
    if (d > threshold) continue;
    if (!best || d < best.distance) best = { name: c, distance: d };
    if (best.distance === 0) break;
  }
  return best;
}

// ---- Nominatim address-index fallback ------------------------------------

type GeoResult = Record<string, unknown> & {
  address?: Record<string, unknown>;
};

function resultContainsBothRoads(
  result: GeoResult,
  roadA: string,
  roadB: string,
): boolean {
  const normalizedDisplay = String(result.display_name ?? '')
    .toLowerCase()
    .replace(/,/g, ' ');
  const variantsA = normalizeRoadName(roadA).map((v) => v.toLowerCase());
  const variantsB = normalizeRoadName(roadB).map((v) => v.toLowerCase());
  const hasA = variantsA.some((v) => v && normalizedDisplay.includes(v));
  const hasB = variantsB.some((v) => v && normalizedDisplay.includes(v));
  return hasA && hasB;
}

async function nominatimIntersection(
  roadA: string,
  roadB: string,
  locality: string | undefined,
): Promise<Intersection[]> {
  const q = `${roadA} and ${roadB}${locality ? `, ${locality}` : ''}`;
  const params = new URLSearchParams({
    format: 'json',
    q,
    addressdetails: '1',
    limit: '5',
    countrycodes: 'us',
    viewbox: WA_VIEWBOX,
    bounded: '1',
  });
  const res = await fetch(`${NOMINATIM_BASE}?${params.toString()}`, {
    headers: {
      'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
      Accept: 'application/json',
    },
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const arr = (await res.json()) as GeoResult[];
  const out: Intersection[] = [];
  for (const r of arr) {
    const lat = parseFloat(String(r.lat));
    const lon = parseFloat(String(r.lon));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (!resultContainsBothRoads(r, roadA, roadB)) continue;
    out.push({
      latitude: lat,
      longitude: lon,
      roadA,
      roadB,
      displayName: String(
        r.display_name ?? `${roadA} & ${roadB}${locality ? `, ${locality}` : ''}`,
      ),
      source: 'nominatim',
      county: extractCounty(r.address),
      dataSource: 'Nominatim',
    });
  }
  return reorderByCountyPriority(out);
}

// ---- Handler -------------------------------------------------------------

export async function POST(req: NextRequest) {
  let body: { roadA?: string; roadB?: string; locality?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const roadA = body.roadA?.trim();
  const roadB = body.roadB?.trim();
  const locality = body.locality?.trim() || undefined;

  if (!roadA || !roadB) {
    return NextResponse.json({ error: 'roadA and roadB required' }, { status: 400 });
  }

  try {
    let bbox: BBox = WA_BBOX;
    let center: { lat: number; lon: number } = { ...HOME_CENTER };

    if (locality) {
      const geo = await geocodeLocality(locality);
      if (geo) {
        center = geo;
        bbox = bboxAround(geo.lat, geo.lon, 25);
      }
    }

    const tried: string[] = [];

    // Stage 1: LAPR Lincoln County
    console.log(`[intersections] Stage 1 (LAPR Lincoln) "${roadA}" x "${roadB}"`);
    const stage1 = await wsdotIntersectionStage(
      roadA,
      roadB,
      HOME_COUNTY_FIPS,
      locality,
      center,
    );
    tried.push('Lincoln County LAPR');
    if (stage1.results.length) {
      return NextResponse.json({
        results: stage1.results,
        bbox,
        center,
        source: 'wsdot-lapr',
        stage: 'lincoln',
        searchedStages: tried,
      });
    }

    // Stage 2: BLM + DNR, Lincoln-County bbox
    console.log(`[intersections] Stage 2 (BLM/DNR Lincoln) "${roadA}" x "${roadB}"`);
    const stage2 = await agencyIntersectionStage(
      roadA,
      roadB,
      LINCOLN_BBOX,
      locality,
      center,
      'Lincoln County',
    );
    tried.push('BLM/DNR Lincoln County');
    if (stage2.results.length) {
      return NextResponse.json({
        results: stage2.results,
        bbox,
        center,
        source: 'agency',
        stage: 'agency-lincoln',
        searchedStages: tried,
      });
    }

    // Stage 3: LAPR bordering counties
    console.log(`[intersections] Stage 3 (LAPR bordering) "${roadA}" x "${roadB}"`);
    const stage3 = await wsdotIntersectionStage(
      roadA,
      roadB,
      [...BORDERING_COUNTY_FIPS],
      locality,
      center,
    );
    tried.push('Bordering counties LAPR');
    if (stage3.results.length) {
      return NextResponse.json({
        results: stage3.results,
        bbox,
        center,
        source: 'wsdot-lapr',
        stage: 'bordering',
        searchedStages: tried,
      });
    }

    // Stage 4: BLM + DNR, bordering-county bbox
    console.log(`[intersections] Stage 4 (BLM/DNR bordering) "${roadA}" x "${roadB}"`);
    const stage4 = await agencyIntersectionStage(
      roadA,
      roadB,
      BORDERING_BBOX,
      locality,
      center,
      'Bordering counties',
    );
    tried.push('BLM/DNR Bordering counties');
    if (stage4.results.length) {
      return NextResponse.json({
        results: stage4.results,
        bbox,
        center,
        source: 'agency',
        stage: 'agency-bordering',
        searchedStages: tried,
      });
    }

    // Stage 5: USGS TNM + USFS Roads (federal datasets, no county filter)
    console.log(`[intersections] Stage 5 (USGS/USFS) "${roadA}" x "${roadB}"`);
    const stage5 = await usgsUsfsIntersectionStage(
      roadA,
      roadB,
      bbox,
      locality,
      center,
    );
    tried.push('USGS TNM + USFS Roads');
    if (stage5.results.length) {
      return NextResponse.json({
        results: stage5.results,
        bbox,
        center,
        source: 'usgs-usfs',
        stage: 'usgs-usfs',
        searchedStages: tried,
      });
    }

    // Stage 6: WSDOT State Routes (when at least one road is a route ref)
    const refA = detectRouteReference(roadA);
    const refB = detectRouteReference(roadB);
    if (refA || refB) {
      console.log(
        `[intersections] Stage 6 (WSDOT routes) "${roadA}" x "${roadB}"` +
          ` refA=${refA ? `${refA.kind}/${refA.number}` : '-'}` +
          ` refB=${refB ? `${refB.kind}/${refB.number}` : '-'}`,
      );
      const stage6 = await wsdotStateRouteStage(
        roadA,
        roadB,
        refA,
        refB,
        locality,
        center,
      );
      tried.push('WSDOT State Routes');
      if (stage6.results.length) {
        return NextResponse.json({
          results: stage6.results,
          bbox,
          center,
          source: 'state-route',
          stage: 'state-routes',
          searchedStages: tried,
        });
      }
    }

    // Stage 7: Overpass (OSM)
    console.log(`[intersections] Stage 7 (Overpass) "${roadA}" x "${roadB}"`);
    const overpass = await overpassIntersection(roadA, roadB, locality, bbox, center);
    tried.push('OpenStreetMap');
    if (overpass.results.length) {
      return NextResponse.json({
        results: overpass.results,
        bbox,
        center,
        source: 'overpass',
        stage: 'overpass',
        searchedStages: tried,
      });
    }

    // Stage 8: LAPR statewide (rural fallback before address index)
    console.log(`[intersections] Stage 8 (LAPR all WA) "${roadA}" x "${roadB}"`);
    const stage8 = await wsdotIntersectionStage(
      roadA,
      roadB,
      undefined,
      locality,
      center,
    );
    tried.push('Statewide LAPR');
    if (stage8.results.length) {
      return NextResponse.json({
        results: stage8.results,
        bbox,
        center,
        source: 'wsdot-lapr',
        stage: 'statewide',
        searchedStages: tried,
      });
    }

    // Stage 9: Nominatim address index
    console.log(`[intersections] Stage 9 (Nominatim) "${roadA}" x "${roadB}"`);
    const nominatimResults = await nominatimIntersection(roadA, roadB, locality);
    tried.push('Nominatim');
    if (nominatimResults.length) {
      return NextResponse.json({
        results: nominatimResults,
        bbox,
        center,
        source: 'nominatim',
        stage: 'nominatim',
        searchedStages: tried,
      });
    }

    // Stage 10: Google Maps — opt-in, silently skipped when no API key.
    // Only push to `tried` when we actually attempted the call so deploys
    // without a key don't expose a phantom stage in the UI's stage list.
    if (process.env.GOOGLE_MAPS_API_KEY) {
      console.log(`[intersections] Stage 10 (Google Maps) "${roadA}" x "${roadB}"`);
      const gmaps = await googleMapsIntersection(roadA, roadB, locality);
      tried.push('Google Maps');
      if (gmaps.length) {
        return NextResponse.json({
          results: gmaps,
          bbox,
          center,
          source: 'google-maps',
          stage: 'google-maps',
          searchedStages: tried,
        });
      }
    }

    // Fuzzy "Did you mean?" — every stage above came up empty, so we don't
    // know whether the failure was a typo, a missing geometry, or roads that
    // simply don't cross. Run the suggestion against the OSM vocabulary for
    // both roads; if either has a close match we surface it. Suffix-stripped
    // Levenshtein keeps "oelschlager rd" ↔ "Oehlschlaeger Road" within
    // threshold despite the suffix mismatch.
    const suggestions: { roadA?: string; roadB?: string } = {};
    let suggestionMessage: string | null = null;
    try {
      const allNames = await fetchAllRoadNames(bbox);
      console.log(
        `[intersections] fuzzy: harvested ${allNames.length} OSM road names from bbox`,
      );
      const mA = findBestMatch(roadA, allNames);
      if (mA && mA.name.trim().toLowerCase() !== roadA.trim().toLowerCase()) {
        suggestions.roadA = mA.name;
      }
      const mB = findBestMatch(roadB, allNames);
      if (mB && mB.name.trim().toLowerCase() !== roadB.trim().toLowerCase()) {
        suggestions.roadB = mB.name;
      }
      const parts: string[] = [];
      if (suggestions.roadA) parts.push(`'${roadA}' → '${suggestions.roadA}'`);
      if (suggestions.roadB) parts.push(`'${roadB}' → '${suggestions.roadB}'`);
      if (parts.length) {
        suggestionMessage = `Did you mean ${parts.join(' and ')}?`;
      }
    } catch (e) {
      console.log(`[intersections] fuzzy lookup failed: ${(e as Error).message}`);
    }

    const baseMessage = `No intersection found. Searched: ${tried.join(' → ')}.`;
    return NextResponse.json({
      results: [],
      bbox,
      center,
      source: null,
      stage: 'none',
      searchedStages: tried,
      suggestions: Object.keys(suggestions).length ? suggestions : undefined,
      message: suggestionMessage
        ? `${suggestionMessage} (${baseMessage})`
        : baseMessage,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Intersection lookup failed.' },
      { status: 502 },
    );
  }
}
