'use client';

import * as React from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Layers,
  Loader2,
  MapPin,
  Route as RouteIcon,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RouteCombobox, RouteOption } from '@/components/ui/route-combobox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { countyPriority, HOME_COUNTY } from '@/lib/county-priority';
import type { FocusPin, ManualPin } from '@/components/map/MapView';

type RouteFull = RouteOption & {
  axis: string | null;
  directions: string | null;
};

type GeoResult = {
  displayName: string;
  latitude: number;
  longitude: number;
  type: string;
  osmId: string | null;
  county: string | null;
};

function CountyBadge({ county }: { county: string | null | undefined }) {
  if (!county) return null;
  const tier = countyPriority(county);
  const cls =
    tier === 0
      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
      : tier === 1
        ? 'bg-amber-100 text-amber-800 border-amber-200'
        : 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span
      className={cn(
        'inline-block rounded-sm border px-1.5 py-px text-[10px] font-semibold leading-none whitespace-nowrap',
        cls,
      )}
    >
      {county}
    </span>
  );
}

function CountyPriorityBanner() {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] leading-snug">
      <span className="font-semibold text-muted-foreground">Priority:</span>{' '}
      <span className="inline-flex items-center gap-1 flex-wrap">
        <span className="rounded-sm border border-emerald-200 bg-emerald-100 px-1 py-px text-[10px] font-semibold text-emerald-800">
          {HOME_COUNTY} County, WA
        </span>
        <span className="text-muted-foreground">→</span>
        <span className="rounded-sm border border-amber-200 bg-amber-100 px-1 py-px text-[10px] font-semibold text-amber-800">
          Bordering
        </span>
        <span className="text-muted-foreground">→</span>
        <span className="rounded-sm border border-slate-200 bg-slate-100 px-1 py-px text-[10px] font-semibold text-slate-700">
          All WA
        </span>
      </span>
    </div>
  );
}

type Props = {
  onFocus: (pin: FocusPin) => void;
  mileposts: boolean;
  onMilepostsChange: (on: boolean) => void;
  zoom: number;
  milepostMinZoom: number;
  pinDropMode: boolean;
  onPinDropModeChange: (on: boolean) => void;
  manualPin: ManualPin | null;
  onClearManualPin: () => void;
};

export default function SearchPanel({
  onFocus,
  mileposts,
  onMilepostsChange,
  zoom,
  milepostMinZoom,
  pinDropMode,
  onPinDropModeChange,
  manualPin,
  onClearManualPin,
}: Props) {
  console.log('SearchPanel mounting');
  const [collapsed, setCollapsed] = React.useState(false);
  const [routes, setRoutes] = React.useState<RouteFull[]>([]);
  const [loadingRoutes, setLoadingRoutes] = React.useState(true);

  React.useEffect(() => {
    fetch('/api/routes')
      .then((r) => r.json())
      .then((data) => {
        setRoutes(data.routes || []);
        setLoadingRoutes(false);
      })
      .catch((err) => {
        console.error('Route fetch error:', err);
        setLoadingRoutes(false);
      });
  }, []);

  return (
    <div className="absolute top-4 right-4 z-[500] w-[380px] max-w-[calc(100vw-2rem)]">
      <div className="rounded-xl border border-slate-200 bg-white/95 backdrop-blur shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-slate-50 to-white border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <MapPin className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight leading-tight">
                WA Milepost Lookup
              </h1>
              <p className="text-[10.5px] text-muted-foreground leading-tight">
                Washington State highway dispatch tool
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-accent transition-colors"
            aria-label={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
        </div>
        {!collapsed && (
          <div className="p-4 space-y-4">
            <CountyPriorityBanner />
            <Tabs defaultValue="route">
              <TabsList>
                <TabsTrigger value="route">Route &amp; MP</TabsTrigger>
                <TabsTrigger value="address">Address</TabsTrigger>
                <TabsTrigger value="intersection">Intersect</TabsTrigger>
              </TabsList>
              <TabsContent value="route">
                <RouteSearchTab routes={routes} loading={loadingRoutes} onFocus={onFocus} />
              </TabsContent>
              <TabsContent value="address">
                <AddressSearchTab onFocus={onFocus} />
              </TabsContent>
              <TabsContent value="intersection">
                <IntersectionSearchTab onFocus={onFocus} />
              </TabsContent>
            </Tabs>
            <LayerToggle
              mileposts={mileposts}
              onMilepostsChange={onMilepostsChange}
              zoom={zoom}
              milepostMinZoom={milepostMinZoom}
            />
            <PinDropPanel
              pinDropMode={pinDropMode}
              onPinDropModeChange={onPinDropModeChange}
              manualPin={manualPin}
              onClearManualPin={onClearManualPin}
            />
          </div>
        )}
      </div>
      <p className="mt-2 px-1 text-[11px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]">
        Data: WSDOT LRS · Geocoding: OSM Nominatim + Overpass
      </p>
    </div>
  );
}

function CopyChip({ value }: { value: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          window.prompt('Copy these coordinates:', value);
        }
      }}
      className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function LayerToggle({
  mileposts,
  onMilepostsChange,
  zoom,
  milepostMinZoom,
}: {
  mileposts: boolean;
  onMilepostsChange: (on: boolean) => void;
  zoom: number;
  milepostMinZoom: number;
}) {
  const zoomTooLow = zoom < milepostMinZoom;
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
      <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
        <span className="flex items-center gap-2 text-sm font-medium">
          <Layers className="h-4 w-4 text-primary" />
          Milepost markers
        </span>
        <span className="relative inline-block">
          <input
            type="checkbox"
            checked={mileposts}
            onChange={(e) => onMilepostsChange(e.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden
            className={cn(
              'block h-5 w-9 rounded-full transition-colors',
              mileposts ? 'bg-primary' : 'bg-slate-300',
            )}
          />
          <span
            aria-hidden
            className={cn(
              'absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
              mileposts && 'translate-x-4',
            )}
          />
        </span>
      </label>
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        {mileposts
          ? zoomTooLow
            ? `Zoom in to level ${milepostMinZoom}+ to see markers (currently ${zoom}).`
            : `Visible at zoom ${milepostMinZoom}+ — currently ${zoom}.`
          : 'Markers hidden.'}
      </p>
    </div>
  );
}

function PinDropPanel({
  pinDropMode,
  onPinDropModeChange,
  manualPin,
  onClearManualPin,
}: {
  pinDropMode: boolean;
  onPinDropModeChange: (on: boolean) => void;
  manualPin: ManualPin | null;
  onClearManualPin: () => void;
}) {
  const coords = manualPin
    ? `${manualPin.lat.toFixed(6)}, ${manualPin.lon.toFixed(6)}`
    : null;
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 space-y-2">
      <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
        <span className="flex items-center gap-2 text-sm font-medium">
          <MapPin className="h-4 w-4 text-amber-600" />
          Pin-drop mode
        </span>
        <span className="relative inline-block">
          <input
            type="checkbox"
            checked={pinDropMode}
            onChange={(e) => onPinDropModeChange(e.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden
            className={cn(
              'block h-5 w-9 rounded-full transition-colors',
              pinDropMode ? 'bg-amber-600' : 'bg-slate-300',
            )}
          />
          <span
            aria-hidden
            className={cn(
              'absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
              pinDropMode && 'translate-x-4',
            )}
          />
        </span>
      </label>
      <p className="text-[11px] text-muted-foreground">
        {pinDropMode
          ? 'Click anywhere on the map to drop a gold pin.'
          : 'Toggle on, then click the map to capture coordinates.'}
      </p>
      {manualPin && coords && (
        <div className="rounded-md border border-amber-200 bg-amber-50/70 p-2 space-y-1">
          <div className="flex items-start justify-between gap-2">
            <div className="text-[11px] font-semibold text-amber-900">
              Manual pin
            </div>
            <button
              type="button"
              onClick={onClearManualPin}
              className="text-[11px] font-medium text-amber-900 hover:underline"
            >
              Clear
            </button>
          </div>
          <div className="text-[11px] font-mono text-foreground/80 tabular-nums">
            {coords}
          </div>
          <CopyChip value={coords} />
        </div>
      )}
    </div>
  );
}

type MilepostMatch = {
  route: string;
  milepost: number;
  latitude: number;
  longitude: number;
  direction: string | null;
  requestedMilepost: number;
  delta: number;
};

function RouteSearchTab({
  routes,
  loading,
  onFocus,
}: {
  routes: RouteFull[];
  loading: boolean;
  onFocus: (pin: FocusPin) => void;
}) {
  const [routeId, setRouteId] = React.useState<string | null>(null);
  const [direction, setDirection] = React.useState<string | null>(null);
  const [mpStr, setMpStr] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<MilepostMatch | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  const selected = routes.find((r) => r.id === routeId) || null;
  const directionsAvailable = (selected?.directions || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  React.useEffect(() => {
    if (!selected) {
      setDirection(null);
      return;
    }
    if (direction && !directionsAvailable.includes(direction)) {
      setDirection(null);
    }
  }, [routeId]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => () => abortRef.current?.abort(), []);

  const isEmpty = !routeId && !direction && !mpStr && !error && !result;

  function clear() {
    abortRef.current?.abort();
    abortRef.current = null;
    setRouteId(null);
    setDirection(null);
    setMpStr('');
    setError(null);
    setResult(null);
    setBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!routeId) {
      setError('Pick a route first.');
      return;
    }
    const mp = parseFloat(mpStr);
    if (!Number.isFinite(mp)) {
      setError('Enter a valid milepost number.');
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const params = new URLSearchParams({ routeId, milepost: String(mp) });
      if (direction) params.set('direction', direction);
      const res = await fetch(`/api/lookup?${params.toString()}`, { signal: ac.signal });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Milepost not found.');
        return;
      }
      const data = await res.json();
      const m = data.match as MilepostMatch;
      setResult(m);
      const sub =
        m.delta > 0.5
          ? `Closest milepost: ${m.milepost.toFixed(2)} (you asked for ${m.requestedMilepost})`
          : `Milepost ${m.milepost.toFixed(2)}`;
      onFocus({
        kind: 'milepost',
        latitude: m.latitude,
        longitude: m.longitude,
        title: `${m.route}${m.direction ? ` (${m.direction})` : ''} · MP ${m.milepost.toFixed(2)}`,
        subtitle: sub,
      });
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      setError('Lookup failed. Try again.');
    } finally {
      if (!ac.signal.aborted) setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3.5">
      <div className="space-y-1.5">
        <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Route
        </label>
        <RouteCombobox
          options={routes}
          value={routeId}
          onChange={setRouteId}
          disabled={loading}
          placeholder={loading ? 'Loading routes…' : 'Search routes…'}
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
          <Compass className="h-3 w-3" />
          Direction of Travel
        </label>
        <div className="grid grid-cols-4 gap-1.5">
          {(['N', 'S', 'E', 'W'] as const).map((d) => {
            const enabled = directionsAvailable.includes(d);
            const selectedNow = direction === d;
            return (
              <button
                key={d}
                type="button"
                disabled={!enabled}
                onClick={() => setDirection(selectedNow ? null : d)}
                className={cn(
                  'h-9 rounded-md border text-sm font-semibold transition-colors',
                  selectedNow
                    ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                    : enabled
                      ? 'bg-background hover:bg-accent border-slate-200'
                      : 'bg-slate-50 text-muted-foreground/40 border-slate-100 cursor-not-allowed',
                )}
              >
                {d}
              </button>
            );
          })}
        </div>
        {selected && directionsAvailable.length === 0 && (
          <p className="text-[11px] text-muted-foreground">No directional data for this route.</p>
        )}
        {!selected && (
          <p className="text-[11px] text-muted-foreground">
            Pick a route to see available directions.
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Milepost
        </label>
        <Input
          type="number"
          step="0.1"
          inputMode="decimal"
          placeholder="e.g. 145.5"
          value={mpStr}
          onChange={(e) => setMpStr(e.target.value)}
        />
      </div>

      {error && <p className="text-xs text-destructive font-medium">{error}</p>}

      <div className="flex gap-2">
        <Button type="submit" disabled={busy} className="flex-1 h-10">
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4 mr-1.5" />
          )}
          {busy ? 'Searching…' : 'Find Location'}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={clear}
          disabled={isEmpty && !busy}
          className="h-10 px-3"
          aria-label="Clear search"
        >
          Clear
        </Button>
      </div>

      {result && (
        <MatchCard
          title={`${result.route}${result.direction ? ` (${result.direction})` : ''} · MP ${result.milepost.toFixed(2)}`}
          subtitle={
            result.delta > 0.5
              ? `Closest to MP ${result.requestedMilepost} (Δ ${result.delta.toFixed(2)} mi)`
              : null
          }
          lat={result.latitude}
          lon={result.longitude}
        />
      )}
    </form>
  );
}

function AddressSearchTab({ onFocus }: { onFocus: (pin: FocusPin) => void }) {
  const [query, setQuery] = React.useState('');
  const [suggestions, setSuggestions] = React.useState<GeoResult[]>([]);
  const [showSuggestions, setShowSuggestions] = React.useState(false);
  const [typeaheadBusy, setTypeaheadBusy] = React.useState(false);
  const [submitBusy, setSubmitBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<GeoResult | null>(null);

  const abortRef = React.useRef<AbortController | null>(null);
  const lastFetchedQuery = React.useRef<string>('');

  React.useEffect(() => {
    const q = query.trim();
    if (q.length < 3) {
      setSuggestions([]);
      setTypeaheadBusy(false);
      abortRef.current?.abort();
      return;
    }
    if (q === lastFetchedQuery.current) return;

    const handle = setTimeout(() => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setTypeaheadBusy(true);
      lastFetchedQuery.current = q;
      fetch(`/api/geocode?typeahead=true&limit=5&q=${encodeURIComponent(q)}`, {
        signal: ac.signal,
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http'))))
        .then((data) => {
          setSuggestions(data.results ?? []);
          setShowSuggestions(true);
        })
        .catch((err) => {
          if ((err as { name?: string }).name === 'AbortError') return;
        })
        .finally(() => {
          if (!ac.signal.aborted) setTypeaheadBusy(false);
        });
    }, 300);

    return () => clearTimeout(handle);
  }, [query]);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  function pick(r: GeoResult) {
    setPicked(r);
    setQuery(r.displayName);
    setShowSuggestions(false);
    setError(null);
    onFocus({
      kind: 'address',
      latitude: r.latitude,
      longitude: r.longitude,
      title: r.displayName.split(',').slice(0, 2).join(','),
      subtitle: r.displayName,
    });
  }

  function clearQuery() {
    abortRef.current?.abort();
    abortRef.current = null;
    lastFetchedQuery.current = '';
    setQuery('');
    setSuggestions([]);
    setShowSuggestions(false);
    setPicked(null);
    setError(null);
    setTypeaheadBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setShowSuggestions(false);
    setSubmitBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { signal: ac.signal });
      if (!res.ok) {
        setError('Geocoding service error. Try again.');
        return;
      }
      const data = await res.json();
      const results: GeoResult[] = data.results ?? [];
      if (!results.length) {
        setError('No matches in Washington for that address.');
        return;
      }
      pick(results[0]);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      setError('Geocoding failed. Check your connection.');
    } finally {
      if (!ac.signal.aborted) setSubmitBusy(false);
    }
  }

  return (
    <div className="space-y-3.5">
      <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Address
          </label>
          <div className="relative">
            <Input
              placeholder="e.g. 1234 Main St, Spokane, WA"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
              }}
              onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              autoComplete="off"
              className={cn(query && 'pr-16')}
            />
            {typeaheadBusy && (
              <Loader2 className="absolute right-8 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
            )}
            {query && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  clearQuery();
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                aria-label="Clear address"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-10 rounded-md border border-slate-200 bg-white shadow-lg max-h-60 overflow-y-auto">
                {suggestions.map((r, i) => (
                  <button
                    key={`${r.osmId ?? i}-${r.displayName}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(r);
                    }}
                    className="w-full text-left text-xs px-2.5 py-2 flex items-start gap-2 border-b border-slate-100 last:border-b-0 hover:bg-accent transition-colors"
                  >
                    <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 leading-snug">
                      <span className="line-clamp-2">{r.displayName}</span>
                      {r.county && (
                        <span className="mt-1 inline-block">
                          <CountyBadge county={r.county} />
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {error && <p className="text-xs text-destructive font-medium">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" disabled={submitBusy} className="flex-1 h-10">
            {submitBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4 mr-1.5" />
            )}
            {submitBusy ? 'Searching…' : 'Search'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={clearQuery}
            disabled={!query && !picked && !error && !submitBusy}
            className="h-10 px-3"
            aria-label="Clear search"
          >
            Clear
          </Button>
        </div>
      </form>

      {picked && (
        <MatchCard
          title={picked.displayName.split(',').slice(0, 2).join(',')}
          subtitle={picked.displayName}
          lat={picked.latitude}
          lon={picked.longitude}
          county={picked.county}
        />
      )}
    </div>
  );
}

type IntersectionResult = {
  latitude: number;
  longitude: number;
  roadA: string;
  roadB: string;
  displayName: string;
  county?: string | null;
  source?:
    | 'wsdot-lapr'
    | 'state-route'
    | 'agency'
    | 'usgs-usfs'
    | 'overpass'
    | 'nominatim'
    | 'google-maps'
    | null;
  dataSource?: string;
};

// Color-coded per source so the dispatcher can tell at a glance whether the
// hit came from the canonical local-roads layer (LAPR), a state highway,
// a federal/state-land road dataset (BLM/DNR, USGS/USFS), OSM, the address
// index, or Google Maps.
function sourceTagClasses(dataSource: string): string {
  if (dataSource.startsWith('WSDOT State Routes')) {
    return 'border-blue-200 bg-blue-50 text-blue-800';
  }
  if (dataSource.startsWith('BLM/DNR')) {
    return 'border-amber-200 bg-amber-50 text-amber-800';
  }
  if (dataSource === 'USGS TNM / USFS') {
    return 'border-teal-300 bg-teal-50 text-teal-900';
  }
  if (dataSource === 'OpenStreetMap') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  }
  if (dataSource === 'Nominatim') {
    return 'border-violet-200 bg-violet-50 text-violet-800';
  }
  if (dataSource === 'Google Maps') {
    return 'border-slate-900 bg-slate-900 text-white';
  }
  return 'border-slate-200 bg-slate-50 text-slate-700';
}

function SourceTag({ dataSource }: { dataSource: string | undefined }) {
  if (!dataSource) return null;
  return (
    <span
      className={cn(
        'inline-block rounded-sm border px-1.5 py-px text-[10px] font-semibold leading-none whitespace-nowrap',
        sourceTagClasses(dataSource),
      )}
    >
      {dataSource}
    </span>
  );
}

function StageList({
  stages,
  foundStage,
}: {
  stages: string[];
  foundStage: string | null;
}) {
  if (!stages.length) return null;
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2 space-y-1">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Search stages
      </div>
      <ul className="space-y-0.5">
        {stages.map((s) => {
          const isFound = s === foundStage;
          return (
            <li
              key={s}
              className={cn(
                'flex items-center gap-1.5 text-[11px] leading-snug',
                isFound
                  ? 'font-semibold text-emerald-700'
                  : 'text-muted-foreground',
              )}
            >
              <span aria-hidden className="w-3 inline-flex justify-center">
                {isFound ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <X className="h-3 w-3" />
                )}
              </span>
              <span>{s}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function IntersectionSearchTab({ onFocus }: { onFocus: (pin: FocusPin) => void }) {
  const [roadA, setRoadA] = React.useState('');
  const [roadB, setRoadB] = React.useState('');
  const [locality, setLocality] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<IntersectionResult[] | null>(null);
  const [picked, setPicked] = React.useState<IntersectionResult | null>(null);
  const [emptyMessage, setEmptyMessage] = React.useState<string | null>(null);
  const [suggestions, setSuggestions] = React.useState<{ roadA?: string; roadB?: string } | null>(
    null,
  );
  const [searchedStages, setSearchedStages] = React.useState<string[]>([]);
  const [foundStage, setFoundStage] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => abortRef.current?.abort(), []);

  const isEmpty =
    !roadA &&
    !roadB &&
    !locality &&
    !error &&
    !results &&
    !picked &&
    !emptyMessage &&
    !suggestions &&
    searchedStages.length === 0;

  function clear() {
    abortRef.current?.abort();
    abortRef.current = null;
    setRoadA('');
    setRoadB('');
    setLocality('');
    setError(null);
    setResults(null);
    setPicked(null);
    setEmptyMessage(null);
    setSuggestions(null);
    setSearchedStages([]);
    setFoundStage(null);
    setBusy(false);
  }

  function cancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setError(null);
  }

  function pick(r: IntersectionResult) {
    setPicked(r);
    onFocus({
      kind: 'address',
      latitude: r.latitude,
      longitude: r.longitude,
      title: `${r.roadA} & ${r.roadB}`,
      subtitle: r.displayName,
    });
  }

  async function runSearch(a: string, b: string, loc: string) {
    if (!a || !b) {
      setError('Enter both road names.');
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError(null);
    setResults(null);
    setPicked(null);
    setEmptyMessage(null);
    setSuggestions(null);
    setSearchedStages([]);
    setFoundStage(null);
    try {
      const res = await fetch('/api/intersections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roadA: a, roadB: b, locality: loc || undefined }),
        signal: ac.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Intersection lookup failed.');
        return;
      }
      const list: IntersectionResult[] = data.results ?? [];
      const stages: string[] = Array.isArray(data.searchedStages) ? data.searchedStages : [];
      setResults(list);
      setSearchedStages(stages);
      // The successful stage is the last one attempted when results came back.
      setFoundStage(list.length > 0 && stages.length > 0 ? stages[stages.length - 1] : null);
      if (list.length === 0 && typeof data.message === 'string') {
        setEmptyMessage(data.message);
      }
      if (data.suggestions && (data.suggestions.roadA || data.suggestions.roadB)) {
        setSuggestions(data.suggestions);
      }
      if (list.length === 1) pick(list[0]);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') {
        // Manual cancel already reset busy/error; nothing else to do.
        return;
      }
      setError('Intersection lookup failed. Check your connection.');
    } finally {
      if (!ac.signal.aborted) setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void runSearch(roadA.trim(), roadB.trim(), locality.trim());
  }

  function applySuggestion(field: 'roadA' | 'roadB', value: string) {
    const a = field === 'roadA' ? value : roadA.trim();
    const b = field === 'roadB' ? value : roadB.trim();
    if (field === 'roadA') setRoadA(value);
    else setRoadB(value);
    void runSearch(a, b, locality.trim());
  }

  return (
    <div className="space-y-3.5">
      <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
            <RouteIcon className="h-3 w-3" />
            Road 1
          </label>
          <Input
            placeholder="e.g. Main St"
            value={roadA}
            onChange={(e) => setRoadA(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
            <RouteIcon className="h-3 w-3" />
            Road 2
          </label>
          <Input
            placeholder="e.g. 9th Ave"
            value={roadB}
            onChange={(e) => setRoadB(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            City / Town (optional)
          </label>
          <Input
            placeholder="e.g. Davenport, WA"
            value={locality}
            onChange={(e) => setLocality(e.target.value)}
          />
          <p className="text-[11px] text-muted-foreground">
            Narrows the search; without it the entire state is scanned (slower).
          </p>
        </div>

        {error && <p className="text-xs text-destructive font-medium">{error}</p>}

        <div className="flex gap-2">
          {busy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={cancel}
              className="flex-1 h-10"
            >
              <X className="h-4 w-4 mr-1.5" />
              Cancel
            </Button>
          ) : (
            <Button type="submit" className="flex-1 h-10">
              <Search className="h-4 w-4 mr-1.5" />
              Find Intersection
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={clear}
            disabled={isEmpty && !busy}
            className="h-10 px-3"
            aria-label="Clear search"
          >
            Clear
          </Button>
        </div>
      </form>

      {searchedStages.length > 0 && (
        <StageList stages={searchedStages} foundStage={foundStage} />
      )}

      {suggestions && (suggestions.roadA || suggestions.roadB) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 space-y-2 shadow-sm">
          <div className="text-[12px] font-semibold text-amber-900">
            Did you mean…
          </div>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.roadA && (
              <button
                type="button"
                onClick={() => applySuggestion('roadA', suggestions.roadA!)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-400 bg-white px-2.5 py-1 text-[12px] font-semibold text-amber-900 hover:bg-amber-100 transition-colors shadow-sm"
              >
                Road 1: {suggestions.roadA}
              </button>
            )}
            {suggestions.roadB && (
              <button
                type="button"
                onClick={() => applySuggestion('roadB', suggestions.roadB!)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-400 bg-white px-2.5 py-1 text-[12px] font-semibold text-amber-900 hover:bg-amber-100 transition-colors shadow-sm"
              >
                Road 2: {suggestions.roadB}
              </button>
            )}
          </div>
          <div className="text-[11px] text-amber-800/80">
            Click to use the corrected name and re-run the search.
          </div>
        </div>
      )}

      {results && results.length === 0 && (
        <p className="text-xs text-muted-foreground font-medium rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2">
          {emptyMessage ?? 'No intersections found. Try a city name, or check the road spelling.'}
        </p>
      )}

      {results && results.length > 1 && (
        <div className="rounded-md border border-slate-200 bg-slate-50/50 max-h-60 overflow-y-auto">
          {results.map((r, i) => {
            const active = picked === r;
            return (
              <button
                key={`${r.latitude.toFixed(5)}-${r.longitude.toFixed(5)}-${i}`}
                type="button"
                onClick={() => pick(r)}
                className={cn(
                  'w-full text-left text-xs px-2.5 py-2 flex items-start gap-2 border-b border-slate-100 last:border-b-0 transition-colors',
                  active ? 'bg-primary/10' : 'hover:bg-accent',
                )}
              >
                <MapPin
                  className={cn(
                    'h-3.5 w-3.5 mt-0.5 shrink-0',
                    active ? 'text-primary' : 'text-muted-foreground',
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {r.roadA} & {r.roadB}
                  </div>
                  <div className="text-[11px] font-mono text-muted-foreground tabular-nums">
                    {r.latitude.toFixed(5)}, {r.longitude.toFixed(5)}
                  </div>
                  {(r.county || r.dataSource) && (
                    <div className="mt-1 flex items-center gap-2">
                      {r.county && <CountyBadge county={r.county} />}
                      <SourceTag dataSource={r.dataSource} />
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {picked && (
        <MatchCard
          title={`${picked.roadA} & ${picked.roadB}`}
          subtitle={picked.displayName}
          lat={picked.latitude}
          lon={picked.longitude}
          county={picked.county}
          dataSource={picked.dataSource}
        />
      )}
    </div>
  );
}

function MatchCard({
  title,
  subtitle,
  lat,
  lon,
  county,
  dataSource,
}: {
  title: string;
  subtitle: string | null;
  lat: number;
  lon: number;
  county?: string | null;
  dataSource?: string;
}) {
  const coords = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold leading-tight">{title}</div>
          {(county || dataSource) && (
            <div className="mt-1 flex items-center gap-2">
              {county && <CountyBadge county={county} />}
              <SourceTag dataSource={dataSource} />
            </div>
          )}
          {subtitle && (
            <div className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2 leading-snug">
              {subtitle}
            </div>
          )}
        </div>
        <CopyChip value={coords} />
      </div>
      <div className="text-[11px] font-mono text-foreground/80 tabular-nums">
        {coords}
      </div>
    </div>
  );
}
