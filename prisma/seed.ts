/**
 * Seed mileposts from WSDOT's authoritative ArcGIS REST endpoint.
 *
 * Endpoint: https://data.wsdot.wa.gov/arcgis/rest/services/Shared/MilepostValues/MapServer/2
 * (Layer 2 = "1 Mile" markers; ~14,260 point features statewide.)
 *
 * The endpoint returns `Latitude`/`Longitude` directly in the attribute payload,
 * so no geometry parsing is required.
 *
 * We page in chunks of 1000 (the service's maxRecordCount) and bulk-insert into
 * SQLite via `createMany`.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const WSDOT_URL =
  'https://data.wsdot.wa.gov/arcgis/rest/services/Shared/MilepostValues/MapServer/2/query';

const PAGE_SIZE = 1000;

type WsdotFeature = {
  attributes: {
    OBJECTID: number;
    RouteID: string | null;
    StateRouteNumber: string | null;
    SRMP: number | null;
    ARM: number | null;
    Direction: string | null;
    AheadBackInd: string | null;
    Latitude: number | null;
    Longitude: number | null;
    RelRouteType?: string | null;
    RelRouteQual?: string | null;
  };
};

type WsdotResponse = {
  features: WsdotFeature[];
  exceededTransferLimit?: boolean;
};

async function fetchPage(offset: number): Promise<WsdotResponse> {
  const params = new URLSearchParams({
    where: '1=1',
    outFields:
      'OBJECTID,RouteID,StateRouteNumber,SRMP,ARM,Direction,AheadBackInd,Latitude,Longitude,RelRouteType,RelRouteQual',
    returnGeometry: 'false',
    resultOffset: String(offset),
    resultRecordCount: String(PAGE_SIZE),
    orderByFields: 'OBJECTID',
    f: 'json',
  });
  const url = `${WSDOT_URL}?${params.toString()}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`WSDOT request failed: ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as WsdotResponse;
}

/**
 * WSDOT StateRouteNumber is a 3-digit code (e.g. "005", "090", "002", "020").
 * The 005 / 090 / 082 / 205 / 405 codes are interstates;
 * 002 / 012 / 097 / 101 / 195 / 395 are US highways; everything else is SR-xxx.
 */
const INTERSTATES = new Set(['005', '090', '082', '182', '205', '405', '705']);
const US_HIGHWAYS = new Set(['002', '012', '097', '101', '195', '395', '101', '030']);

// For numbered interstates and US highways, signage uses canonical N/S or E/W
// direction designators that don't always agree with the route's bounding box
// (e.g. I-205 has a brief NE diagonal in WA, but it's signed N/S nationwide).
// Hard-code these so the UI shows the right buttons; SRs fall back to the
// geometric heuristic.
const AXIS_OVERRIDE: Record<string, 'NS' | 'EW'> = {
  'I-5': 'NS',
  'I-82': 'EW',
  'I-90': 'EW',
  'I-182': 'EW',
  'I-205': 'NS',
  'I-405': 'NS',
  'I-705': 'NS',
  'US-2': 'EW',
  'US-12': 'EW',
  'US-97': 'NS',
  'US-101': 'NS',
  'US-195': 'NS',
  'US-395': 'NS',
};

function classify(stateRouteNumber: string): {
  routeNumber: string;
  routeType: 'INTERSTATE' | 'US_HIGHWAY' | 'STATE_ROUTE';
} {
  // Strip leading zeros for display.
  const numeric = stateRouteNumber.replace(/^0+/, '') || '0';
  if (INTERSTATES.has(stateRouteNumber)) {
    return { routeNumber: `I-${numeric}`, routeType: 'INTERSTATE' };
  }
  if (US_HIGHWAYS.has(stateRouteNumber)) {
    return { routeNumber: `US-${numeric}`, routeType: 'US_HIGHWAY' };
  }
  return { routeNumber: `SR-${numeric}`, routeType: 'STATE_ROUTE' };
}

async function main() {
  console.log('Wiping existing milepost / route data…');
  await prisma.milepost.deleteMany();
  await prisma.route.deleteMany();

  console.log('Fetching mileposts from WSDOT…');
  const features: WsdotFeature[] = [];
  let offset = 0;
  // Hard ceiling well above the known ~14,260 to guard against an endless loop.
  while (offset < 50_000) {
    const page = await fetchPage(offset);
    features.push(...page.features);
    process.stdout.write(`  offset=${offset.toString().padStart(5)} fetched=${page.features.length}\n`);
    if (page.features.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  console.log(`Total features fetched: ${features.length}`);

  // Group by route. The "mainline" of each state route uses RelRouteType="" / RelRouteQual="";
  // ramps/spurs have non-empty qualifiers. We only seed mainline mile markers — those are
  // what dispatchers reference.
  type RawPoint = {
    milepost: number;
    latitude: number;
    longitude: number;
    rawDir: string | null; // 'i' | 'd' from WSDOT
  };
  type RouteAgg = {
    routeNumber: string;
    routeType: string;
    points: RawPoint[];
  };
  const byRoute = new Map<string, RouteAgg>();

  let skippedRamps = 0;
  let skippedBadGeom = 0;
  let skippedNoSrmp = 0;

  for (const feat of features) {
    const a = feat.attributes;
    // Only mainline (no qualifier) — drop ramps, spurs, alternates from the marker set.
    if ((a.RelRouteType && a.RelRouteType.trim()) || (a.RelRouteQual && a.RelRouteQual.trim())) {
      skippedRamps++;
      continue;
    }
    if (!a.StateRouteNumber) continue;
    if (a.Latitude == null || a.Longitude == null) {
      skippedBadGeom++;
      continue;
    }
    if (a.SRMP == null) {
      skippedNoSrmp++;
      continue;
    }
    const { routeNumber, routeType } = classify(a.StateRouteNumber);
    const rawDir = ((a.Direction || '').trim() || null)?.toLowerCase() || null;
    let agg = byRoute.get(routeNumber);
    if (!agg) {
      agg = { routeNumber, routeType, points: [] };
      byRoute.set(routeNumber, agg);
    }
    agg.points.push({
      milepost: a.SRMP,
      latitude: a.Latitude,
      longitude: a.Longitude,
      rawDir,
    });
  }
  console.log(
    `Grouped into ${byRoute.size} routes. Skipped: ramps=${skippedRamps}, badGeom=${skippedBadGeom}, noSrmp=${skippedNoSrmp}.`,
  );

  // Insert routes first, then bulk-insert mileposts referencing them.
  const sortedRoutes = Array.from(byRoute.values()).sort((a, b) =>
    a.routeNumber.localeCompare(b.routeNumber, undefined, { numeric: true }),
  );
  let totalMileposts = 0;
  for (const r of sortedRoutes) {
    // Prefer the canonical axis for signed interstates and US highways; otherwise
    // infer from the bounding box (latitude span vs longitude span, with a cosine
    // adjustment because 1° lat ≈ 0.68° lng at ~47°N).
    let axis: 'NS' | 'EW';
    if (AXIS_OVERRIDE[r.routeNumber]) {
      axis = AXIS_OVERRIDE[r.routeNumber];
    } else {
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      for (const p of r.points) {
        if (p.latitude < minLat) minLat = p.latitude;
        if (p.latitude > maxLat) maxLat = p.latitude;
        if (p.longitude < minLng) minLng = p.longitude;
        if (p.longitude > maxLng) maxLng = p.longitude;
      }
      const latSpan = maxLat - minLat;
      const lngSpan = maxLng - minLng;
      axis = latSpan * 0.68 >= lngSpan ? 'NS' : 'EW';
    }

    // Translate WSDOT increasing/decreasing markers to compass:
    // increasing → N (NS axis) or E (EW axis); decreasing → S or W.
    const toCompass = (raw: string | null): string | null => {
      if (!raw) return null;
      if (raw === 'i') return axis === 'NS' ? 'N' : 'E';
      if (raw === 'd') return axis === 'NS' ? 'S' : 'W';
      return raw.toUpperCase();
    };

    const compassDirs = new Set<string>();
    const seen = new Set<string>();
    const rows: Array<{
      routeId: string;
      milepost: number;
      latitude: number;
      longitude: number;
      direction: string | null;
    }> = [];
    const route = await prisma.route.create({
      data: {
        routeNumber: r.routeNumber,
        routeType: r.routeType,
        axis,
      },
    });
    for (const p of r.points) {
      const compass = toCompass(p.rawDir);
      if (compass) compassDirs.add(compass);
      const key = `${p.milepost.toFixed(2)}|${compass || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        routeId: route.id,
        milepost: p.milepost,
        latitude: p.latitude,
        longitude: p.longitude,
        direction: compass,
      });
    }
    // Update directions summary now that we know what compass directions appeared.
    if (compassDirs.size > 0) {
      await prisma.route.update({
        where: { id: route.id },
        data: { directions: Array.from(compassDirs).sort().join(',') },
      });
    }
    const CHUNK = 500;
    for (let i = 0; i < rows.length; i += CHUNK) {
      await prisma.milepost.createMany({ data: rows.slice(i, i + CHUNK) });
    }
    totalMileposts += rows.length;
    console.log(
      `  ${r.routeNumber.padEnd(8)} axis=${axis} ${rows.length
        .toString()
        .padStart(5)} mileposts (${Array.from(compassDirs).sort().join('/') || '—'})`,
    );
  }

  console.log(`\nDone. Inserted ${sortedRoutes.length} routes, ${totalMileposts} mileposts.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
