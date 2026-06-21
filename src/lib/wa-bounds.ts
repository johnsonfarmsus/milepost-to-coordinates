// Hard bounds for Washington State + a small border buffer.
// SW corner is just below the Columbia River; NE corner is just past the Idaho line.
// These are used as Leaflet maxBounds so the user can never pan outside WA.
export const WA_BOUNDS: [[number, number], [number, number]] = [
  [45.5, -124.8],
  [48.9, -116.9],
];

export const WA_CENTER: [number, number] = [47.4, -120.5];

export const WA_DEFAULT_ZOOM = 7;
export const MILEPOST_MIN_ZOOM = 13;
