# Milepost Map

A small map tool for looking up **highway/interstate milepost coordinates** and
**geocoding addresses & intersections**. Type a route + milepost (or an address
like `Maple St and Oak St, Davenport, WA`) and the map centers on the spot and
shows a copyable lat/long.

It ships configured for **Washington State**, with an extra ranking bias toward
one home county, because it grew out of a regional dispatch use case. Both the
state and the home-region focus are just configuration — see
[Retargeting to your region](#retargeting-to-your-region) to point it at
somewhere else.

> Live demo: **ataary.com/milepost-to-coordinates/**

## Stack

- Next.js 14 (App Router) · TypeScript · Tailwind
- Leaflet via `react-leaflet` (OpenStreetMap tiles)
- Prisma + SQLite for routes / mileposts
- shadcn-style UI primitives (Radix + `cmdk`)
- OSM Nominatim + Overpass for address / intersection geocoding
- Public agency ArcGIS layers (WSDOT, BLM, USGS, USFS, WA DNR) for road geometry

No API keys are required to run it. (There is an *optional* Google Maps
geocoding fallback that stays disabled unless `GOOGLE_MAPS_API_KEY` is set in
the environment — it is off by default and the app works fully without it.)

## Data

Mileposts come from **WSDOT's public ArcGIS REST endpoint**:

```
https://data.wsdot.wa.gov/arcgis/rest/services/Shared/MilepostValues/MapServer/2
```

This is the "1 Mile" marker layer — ~14k point features statewide, each with
`Latitude` / `Longitude`, a `Direction` (`i` = increasing, `d` = decreasing),
and `SRMP` (State Route Mile Post).

`prisma/seed.ts` walks the layer in pages of 1000, groups mainline points by
state route number (dropping ramps / spurs), classifies each route as
`INTERSTATE | US_HIGHWAY | STATE_ROUTE`, and translates increasing/decreasing
into compass N/S/E/W. After seeding the DB holds **187 routes** and **~14k
mileposts**.

## Local dev

```bash
cp .env.example .env             # DATABASE_URL=file:./dev.db
npm install                      # postinstall runs `prisma generate`
npm run db:setup                 # migrate deploy + seed (~30s, hits WSDOT)
npm run dev                      # http://localhost:3000
```

`db:setup` runs `prisma migrate deploy && tsx prisma/seed.ts`, covering both
schema and data on a fresh checkout. Re-run `npm run seed` alone to refresh
milepost data later.

## Production build

```bash
npm run build                    # produces .next/standalone (output: 'standalone')
npm run start                    # node .next/standalone/server.js
```

The build is a self-contained Node app. To deploy:

1. Set `DATABASE_URL` in the host environment (e.g. `file:/abs/path/data.db` on
   a persistent volume).
2. Run the migration + seed once: `npm run db:setup`.
3. Start it: `npm run start`, typically behind a reverse proxy (nginx/Caddy).

`scripts/copy-static.js` (run automatically in `postbuild`) copies
`.next/static` and `public/` into the standalone tree and strips any bundled
`.env*` so the host's `DATABASE_URL` always wins. `scripts/prod-setup.sh`
applies migrations and seeds only if the DB is empty.

Outbound HTTPS is needed to `nominatim.openstreetmap.org`,
`*.tile.openstreetmap.org`, `overpass-api.de`, and the agency ArcGIS hosts.
Nominatim/Overpass are free, rate-limited services — the app sends a
`User-Agent` identifying the deployment per their usage policy.

## Regional emphasis

The app is tuned for a region in **two independent layers**:

**1. Statewide focus (Washington).** The milepost dataset, the map's
pan/zoom bounds, and the geocoding search window are all scoped to WA.

**2. Home-county bias (Lincoln County).** On top of the statewide data, search
results are *re-ranked* so the home county floats to the top, bordering counties
come next, and everything else falls to the bottom. Intersection searches also
cascade outward from the home county before going statewide. This makes the most
common local lookups land first without hiding the rest of the state.

Neither layer is hard-coded into logic — both are plain constants you can edit.

## Retargeting to your region

Pick the level of change you need. Most people only want #1 and #2.

### 1. Move the map and search window to your area

| What | File | Constants |
|------|------|-----------|
| Map pan limits, initial center, zoom | `src/lib/wa-bounds.ts` | `WA_BOUNDS`, `WA_CENTER`, `WA_DEFAULT_ZOOM`, `MILEPOST_MIN_ZOOM` |
| Nominatim search viewbox (`W,N,E,S`) | `src/app/api/geocode/route.ts` and `src/app/api/intersections/route.ts` | `WA_VIEWBOX` |
| Overpass intersection bbox | `src/app/api/intersections/route.ts` | `WA_BBOX` |

### 2. Change (or remove) the home-county bias

| What | File | Constants |
|------|------|-----------|
| Names used to re-rank address results | `src/lib/county-priority.ts` | `HOME_COUNTY`, `BORDERING_COUNTIES` |
| County **FIPS** codes used to filter the WSDOT road layer | `src/lib/wa-counties.ts` | `HOME_COUNTY_FIPS`, `BORDERING_COUNTY_FIPS`, `COUNTY_FIPS_TO_NAME` |
| Bounding boxes for the cascading agency queries | `src/lib/county-bboxes.ts` | `LINCOLN_BBOX`, `BORDERING_BBOX` |
| Distance-sort origin when no city is typed | `src/app/api/intersections/route.ts` | `HOME_CENTER` (lat/lon) |

To drop the bias entirely and treat the whole region evenly, set `HOME_COUNTY`
to a value no county will match (and empty `BORDERING_COUNTIES`); the re-rank
then becomes a no-op and results stay in the geocoder's own relevance order.

### 3. Move to a different state (bigger change)

The milepost dataset itself is WSDOT-specific. To use another state:

- **Milepost data:** point `prisma/seed.ts` at your state DOT's equivalent
  milepost layer (any source that yields route number + milepost +
  latitude/longitude + direction works), then re-run `npm run seed`. The Prisma
  schema in `prisma/schema.prisma` is state-agnostic and shouldn't need changes.
- **State road layers:** `src/lib/wsdot-lapr.ts`, `src/lib/wsdot-routes.ts`, and
  `src/lib/wa-dnr.ts` query WA-specific agency services. Swap them for your
  state's equivalents, or remove those stages from the intersection cascade in
  `src/app/api/intersections/route.ts` and rely on the nationwide sources.
- **Nationwide layers need no change:** `src/lib/blm-gtrn.ts`,
  `src/lib/usgs-tnm.ts`, and `src/lib/usfs-roads.ts` (BLM, USGS, USFS) already
  cover the whole country.

## Feature notes

- Map is geofenced to its bounds via Leaflet `maxBounds`.
- Milepost dots render only at zoom ≥ `MILEPOST_MIN_ZOOM` and when the layer
  toggle is on. Markers are fetched per visible bbox via `/api/mileposts`, so the
  client never loads all ~14k at once.
- Route lookup finds the *closest* milepost on the route+direction and surfaces
  the nearest marker plus a delta (handles fractional mileposts like 145.5).
- Address search supports `X and Y, City, ST` intersections by fanning out per
  road through Nominatim, then falling back through agency road layers.

## What's NOT here

- **Auth** — it's a single-page public lookup with no accounts. All API routes
  are open; if you deploy it somewhere sensitive, add your own access control
  and/or rate limiting in front of `/api/geocode` and `/api/intersections`.
- **Real-time / vehicle tracking** — out of scope.
- **Per-tenth-mile markers** — WSDOT publishes a finer "0.2 mile" layer
  (`MapServer/3`); this uses the 1-mile layer. Switching is one URL change in
  `prisma/seed.ts`.

## Credits & data

- Milepost data © [WSDOT](https://wsdot.wa.gov/) (Washington State DOT), via
  their public ArcGIS REST services.
- Map tiles and geocoding © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors (ODbL), via Nominatim and Overpass.
- Additional road geometry from BLM, USGS (The National Map), USFS, and WA DNR
  public services.

## License

Copyright (C) 2026 Ashley Johnson

This program is free software: you can redistribute it and/or modify it under
the terms of the **GNU Affero General Public License** as published by the Free
Software Foundation, either version 3 of the License, or (at your option) any
later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the license along with this program (see
[`LICENSE`](LICENSE)); if not, see <https://www.gnu.org/licenses/>.
