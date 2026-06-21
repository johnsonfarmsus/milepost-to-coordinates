import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

// GET /api/lookup?routeId=...&milepost=...&direction=N
// Returns the closest milepost record (by absolute distance in mileposts) on
// the given route, optionally restricted to a specific compass direction.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const routeId = searchParams.get('routeId');
  const mpStr = searchParams.get('milepost');
  const dir = searchParams.get('direction');

  if (!routeId || !mpStr) {
    return NextResponse.json({ error: 'routeId and milepost required' }, { status: 400 });
  }
  const target = Number(mpStr);
  if (!Number.isFinite(target)) {
    return NextResponse.json({ error: 'milepost must be a number' }, { status: 400 });
  }

  const candidates = await prisma.milepost.findMany({
    where: {
      routeId,
      ...(dir ? { direction: dir } : {}),
    },
    select: {
      id: true,
      milepost: true,
      latitude: true,
      longitude: true,
      direction: true,
      route: { select: { routeNumber: true } },
    },
  });

  if (candidates.length === 0) {
    return NextResponse.json({ error: 'No mileposts found for that route/direction.' }, { status: 404 });
  }

  let best = candidates[0];
  let bestDelta = Math.abs(best.milepost - target);
  for (let i = 1; i < candidates.length; i++) {
    const d = Math.abs(candidates[i].milepost - target);
    if (d < bestDelta) {
      best = candidates[i];
      bestDelta = d;
    }
  }

  return NextResponse.json({
    match: {
      id: best.id,
      route: best.route.routeNumber,
      milepost: best.milepost,
      latitude: best.latitude,
      longitude: best.longitude,
      direction: best.direction,
      requestedMilepost: target,
      delta: bestDelta,
    },
  });
}
