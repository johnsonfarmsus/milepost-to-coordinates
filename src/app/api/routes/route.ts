import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

// DB is seeded by prod-setup.sh after the build, so the route list is not
// available at prerender time on a clean deploy host.
export const dynamic = 'force-dynamic';

// Order by routeType weight then numerically by routeNumber so
// I-5 comes before SR-3, etc.
const TYPE_WEIGHT: Record<string, number> = {
  INTERSTATE: 0,
  US_HIGHWAY: 1,
  STATE_ROUTE: 2,
};

function numericPart(routeNumber: string): number {
  const m = routeNumber.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 9999;
}

export async function GET() {
  const routes = await prisma.route.findMany({
    select: { id: true, routeNumber: true, routeType: true, axis: true, directions: true },
  });
  routes.sort((a, b) => {
    const wa = TYPE_WEIGHT[a.routeType] ?? 9;
    const wb = TYPE_WEIGHT[b.routeType] ?? 9;
    if (wa !== wb) return wa - wb;
    return numericPart(a.routeNumber) - numericPart(b.routeNumber);
  });
  return NextResponse.json({ routes });
}
