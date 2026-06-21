import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

// GET /api/mileposts?bbox=south,west,north,east
// Returns mileposts whose lat/lng falls inside the box.
// Used by the map to render visible markers without loading all 14k at once.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const bbox = searchParams.get('bbox');
  if (!bbox) {
    return NextResponse.json({ error: 'bbox required' }, { status: 400 });
  }
  const parts = bbox.split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return NextResponse.json({ error: 'bbox must be south,west,north,east' }, { status: 400 });
  }
  const [south, west, north, east] = parts;

  const mileposts = await prisma.milepost.findMany({
    where: {
      latitude: { gte: south, lte: north },
      longitude: { gte: west, lte: east },
    },
    select: {
      id: true,
      milepost: true,
      latitude: true,
      longitude: true,
      direction: true,
      route: { select: { routeNumber: true } },
    },
    // Hard ceiling so a zoomed-out fetch can't lock the UI.
    take: 4000,
  });

  return NextResponse.json({
    mileposts: mileposts.map((m) => ({
      id: m.id,
      route: m.route.routeNumber,
      milepost: m.milepost,
      latitude: m.latitude,
      longitude: m.longitude,
      direction: m.direction,
    })),
  });
}
