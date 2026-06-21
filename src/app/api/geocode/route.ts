import { NextRequest, NextResponse } from 'next/server';
import { extractCounty, reorderByCountyPriority } from '@/lib/county-priority';

// Nominatim does not have native intersection support — searching
// "Maple St and Oak St, Springfield, WA" usually returns 0 results.
// We fan out: try the literal query, then try each road independently with
// the city/state suffix kept intact, then fall back to just the locality.
// Best-effort results from every successful step are merged and returned
// so the dispatcher can pick the right pin.

type RawResult = Record<string, unknown> & {
  address?: Record<string, unknown>;
};

type GeoResult = {
  displayName: string;
  latitude: number;
  longitude: number;
  type: string;
  osmId: string | null;
  county: string | null;
};

const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org/search';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// WA bounding box for Nominatim viewbox: (left,top,right,bottom) = (W,N,E,S).
const WA_VIEWBOX = '-125.0,49.1,-116.7,45.4';

async function nominatim(q: string, limit = 6): Promise<RawResult[]> {
  const params = new URLSearchParams({
    format: 'json',
    q,
    addressdetails: '1',
    limit: String(limit),
    countrycodes: 'us',
    viewbox: WA_VIEWBOX,
    bounded: '1',
  });
  const res = await fetch(`${NOMINATIM_BASE}?${params.toString()}`, {
    headers: {
      'User-Agent': 'WaMilepostMap/1.0 (ataary.com/milepost-to-coordinates)',
      Accept: 'application/json',
    },
    // Nominatim's free tier is unhappy with bursts; one slow request is fine.
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`Nominatim ${res.status}`);
  }
  return (await res.json()) as RawResult[];
}

const INTERSECTION_SEPARATORS = /\s+(?:and|&|@|at)\s+|\s*\/\s*/i;

type Parsed = {
  // If the query looked like an intersection, the two road names.
  roadA: string | null;
  roadB: string | null;
  // City + state context (everything after the last comma if it looks locality-ish).
  // Falls back to the whole query when no comma is present.
  locality: string | null;
};

// Pull "X and Y, City, State" / "X & Y at Z, City" into structured pieces.
// Lenient on purpose — dispatchers will type whatever feels natural.
function parse(q: string): Parsed {
  // Detect the locality suffix: take all trailing comma-separated parts that
  // *don't* contain a road keyword. e.g. "Maple St and Oak St, Davenport, WA"
  // → roads = "Maple St and Oak St", locality = "Davenport, WA".
  const parts = q.split(',').map((s) => s.trim()).filter(Boolean);
  let split = parts.length;
  const ROAD_TOKEN = /\b(st|street|ave|avenue|rd|road|hwy|highway|blvd|ln|lane|dr|drive|pkwy|parkway|way|ct|court|i-?\d|us-?\d|sr-?\d)\b/i;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (ROAD_TOKEN.test(parts[i])) {
      split = i + 1;
      break;
    }
  }
  const roadsPart = parts.slice(0, split).join(', ').trim();
  const locality = parts.slice(split).join(', ').trim() || null;

  // Now try to split roadsPart on an intersection separator.
  const m = roadsPart.match(INTERSECTION_SEPARATORS);
  let roadA: string | null = null;
  let roadB: string | null = null;
  if (m && m.index !== undefined) {
    roadA = roadsPart.slice(0, m.index).trim() || null;
    roadB = roadsPart.slice(m.index + m[0].length).trim() || null;
  }
  return { roadA, roadB, locality };
}

function toResult(d: RawResult): GeoResult {
  return {
    displayName: String(d.display_name ?? ''),
    latitude: parseFloat(String(d.lat)),
    longitude: parseFloat(String(d.lon)),
    type: String(d.type ?? ''),
    osmId: d.osm_id != null ? String(d.osm_id) : null,
    county: extractCounty(d.address),
  };
}

function dedupe(results: GeoResult[]): GeoResult[] {
  const seen = new Set<string>();
  const out: GeoResult[] = [];
  for (const r of results) {
    if (!Number.isFinite(r.latitude) || !Number.isFinite(r.longitude)) continue;
    // Round to ~10m so two near-identical pins from different queries collapse.
    const key = `${r.latitude.toFixed(4)},${r.longitude.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q')?.trim();
  if (!q) {
    return NextResponse.json({ error: 'q required' }, { status: 400 });
  }

  const limitParam = parseInt(searchParams.get('limit') ?? '', 10);
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 10) : 6;
  const typeahead = searchParams.get('typeahead') === 'true';

  try {
    // Typeahead path: one fast Nominatim call, no intersection fanout, no
    // locality fallback. Keeps each keystroke under the 1 req/sec budget
    // and returns quickly enough to feel live.
    if (typeahead) {
      const data = await nominatim(q, limit);
      const deduped = dedupe(data.map(toResult));
      const reordered = reorderByCountyPriority(deduped);
      const results = reordered.slice(0, limit);
      return NextResponse.json({ results });
    }

    const collected: GeoResult[] = [];

    // 1. Literal query — often works for plain addresses.
    const literal = await nominatim(q, limit);
    collected.push(...literal.map(toResult));

    // 2. If it looks like an intersection AND the literal didn't already
    //    return enough hits, fan out per road and merge. Each per-road call
    //    is paced to stay under Nominatim's 1 req/sec free-tier limit.
    //    Skipping when literal>=3 keeps usage polite for normal addresses.
    const parsed = parse(q);
    const needsFanout = parsed.roadA && parsed.roadB && collected.length < 3;
    if (needsFanout && parsed.roadA && parsed.roadB) {
      const localitySuffix = parsed.locality ? `, ${parsed.locality}` : '';
      const variants = [
        `${parsed.roadA}${localitySuffix}`,
        `${parsed.roadB}${localitySuffix}`,
      ];
      for (const v of variants) {
        if (collected.length >= limit) break;
        await sleep(1100);
        const data = await nominatim(v, 3);
        collected.push(...data.map(toResult));
      }
    }

    // 3. Last-ditch: drop a pin on the locality so the dispatcher at least
    //    lands near the right town. Useful when one of the road names is
    //    misspelled or missing from OSM entirely.
    if (collected.length === 0 && parsed.locality) {
      await sleep(1100);
      const data = await nominatim(parsed.locality, 1);
      collected.push(...data.map(toResult));
    }

    const deduped = dedupe(collected);
    const reordered = reorderByCountyPriority(deduped);
    const results = reordered.slice(0, limit);
    return NextResponse.json({ results });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Geocoding error' },
      { status: 502 },
    );
  }
}
