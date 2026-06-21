// Approximate bounding boxes for the home county (Lincoln) and the ring of
// counties that border it, used to constrain agency road queries (BLM GTRN,
// WA DNR) which lack a county FIPS attribute the way LAPR does. These are
// intentionally generous — better to query a slightly wider envelope and let
// downstream intersection logic filter than to miss a road that hugs a
// county line.

export type BBox = { south: number; west: number; north: number; east: number };

export const LINCOLN_BBOX: BBox = {
  south: 47.2,
  west: -119.2,
  north: 48.0,
  east: -117.7,
};

export const BORDERING_BBOX: BBox = {
  south: 46.8,
  west: -119.8,
  north: 48.5,
  east: -117.0,
};

export function isPointInBBox(lat: number, lon: number, bbox: BBox): boolean {
  return (
    lat >= bbox.south && lat <= bbox.north && lon >= bbox.west && lon <= bbox.east
  );
}
