'use client';

import * as React from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Copy, Check } from 'lucide-react';
import {
  MILEPOST_MIN_ZOOM,
  WA_BOUNDS,
  WA_CENTER,
  WA_DEFAULT_ZOOM,
} from '@/lib/wa-bounds';

export type ApiMilepost = {
  id: string;
  route: string;
  milepost: number;
  latitude: number;
  longitude: number;
  direction: string | null;
};

export type FocusPin = {
  kind: 'milepost' | 'address';
  latitude: number;
  longitude: number;
  title: string;
  subtitle?: string;
};

export type ManualPin = {
  lat: number;
  lon: number;
};

type Props = {
  focus: FocusPin | null;
  // Bumped by parent when a new focus arrives so we can re-fly even if
  // the user has since moved the map.
  focusVersion: number;
  mileposts: boolean;
  onZoomChange: (z: number) => void;
  // Pin-drop mode lets the dispatcher drop a gold marker anywhere on the
  // map to capture lat/lon for places no automated search can find. Lives
  // in parent state so the marker persists across search-result changes.
  pinDropMode: boolean;
  manualPin: ManualPin | null;
  onManualPinDrop: (pin: ManualPin) => void;
  onClearManualPin: () => void;
};

const mileDot = (label: string) =>
  L.divIcon({
    className: '',
    html: `<div style="position:relative;width:10px;height:10px"><div class="milepost-dot" style="width:10px;height:10px"></div><div class="milepost-label">${label}</div></div>`,
    iconSize: [40, 20],
    iconAnchor: [5, 5],
  });

const pinIcon = L.divIcon({
  className: 'search-pin',
  html: `<svg width="32" height="40" viewBox="0 0 32 40" xmlns="http://www.w3.org/2000/svg">
    <path d="M16 0C7.16 0 0 7.16 0 16c0 11 16 24 16 24s16-13 16-24C32 7.16 24.84 0 16 0z" fill="#dc2626"/>
    <circle cx="16" cy="16" r="6" fill="#fff"/>
  </svg>`,
  iconSize: [32, 40],
  iconAnchor: [16, 40],
  popupAnchor: [0, -36],
});

// Gold variant for manual drops — distinct from the red search-result pin so
// the dispatcher never confuses an automated hit with a hand-placed one.
const manualPinIcon = L.divIcon({
  className: 'manual-pin',
  html: `<svg width="32" height="40" viewBox="0 0 32 40" xmlns="http://www.w3.org/2000/svg">
    <path d="M16 0C7.16 0 0 7.16 0 16c0 11 16 24 16 24s16-13 16-24C32 7.16 24.84 0 16 0z" fill="#d97706" stroke="#78350f" stroke-width="1"/>
    <circle cx="16" cy="16" r="6" fill="#fff"/>
  </svg>`,
  iconSize: [32, 40],
  iconAnchor: [16, 40],
  popupAnchor: [0, -36],
});

function CopyButton({ value }: { value: string }) {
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
          // Clipboard blocked — fall back to selection.
          window.prompt('Copy these coordinates:', value);
        }
      }}
      className="inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function MilepostsLayer({ enabled, onZoomChange }: { enabled: boolean; onZoomChange: (z: number) => void }) {
  const map = useMap();
  const [zoom, setZoom] = React.useState(map.getZoom());
  const [items, setItems] = React.useState<ApiMilepost[]>([]);
  const fetchSeq = React.useRef(0);

  useMapEvents({
    moveend: () => {
      const z = map.getZoom();
      setZoom(z);
      onZoomChange(z);
    },
    zoomend: () => {
      const z = map.getZoom();
      setZoom(z);
      onZoomChange(z);
    },
  });

  React.useEffect(() => {
    if (!enabled || zoom < MILEPOST_MIN_ZOOM) {
      setItems([]);
      return;
    }
    const b = map.getBounds();
    const seq = ++fetchSeq.current;
    const url = `/api/mileposts?bbox=${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
    fetch(url)
      .then((r) => r.json())
      .then((data) => {
        if (seq !== fetchSeq.current) return;
        setItems(data.mileposts || []);
      })
      .catch(() => {
        /* swallow; transient errors shouldn't blank the map */
      });
  }, [enabled, zoom, map]);

  if (!enabled || zoom < MILEPOST_MIN_ZOOM) return null;

  return (
    <>
      {items.map((m) => (
        <Marker key={m.id} position={[m.latitude, m.longitude]} icon={mileDot(String(Math.round(m.milepost)))}>
          <Popup>
            <div className="space-y-1.5">
              <div className="font-semibold text-sm">
                {m.route} {m.direction ? `(${m.direction})` : ''} · MP {m.milepost.toFixed(2)}
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {m.latitude.toFixed(6)}, {m.longitude.toFixed(6)}
              </div>
              <CopyButton value={`${m.latitude.toFixed(6)}, ${m.longitude.toFixed(6)}`} />
            </div>
          </Popup>
        </Marker>
      ))}
    </>
  );
}

function FocusFlyer({ focus, version }: { focus: FocusPin | null; version: number }) {
  const map = useMap();
  React.useEffect(() => {
    if (!focus) return;
    map.flyTo([focus.latitude, focus.longitude], Math.max(map.getZoom(), 13), {
      duration: 0.8,
    });
    // Defer popup open until the fly completes.
    const t = setTimeout(() => {
      // Marker keys remount on version bump, so this is safe.
    }, 700);
    return () => clearTimeout(t);
  }, [focus, version, map]);
  return null;
}

function FocusMarker({ focus, version }: { focus: FocusPin | null; version: number }) {
  const markerRef = React.useRef<L.Marker | null>(null);
  React.useEffect(() => {
    if (!focus || !markerRef.current) return;
    const m = markerRef.current;
    const t = setTimeout(() => m.openPopup(), 750);
    return () => clearTimeout(t);
  }, [focus, version]);
  if (!focus) return null;
  return (
    <Marker
      key={version}
      ref={markerRef}
      position={[focus.latitude, focus.longitude]}
      icon={pinIcon}
    >
      <Popup>
        <div className="space-y-1.5 min-w-[200px]">
          <div className="font-semibold text-sm">{focus.title}</div>
          {focus.subtitle && (
            <div className="text-xs text-muted-foreground">{focus.subtitle}</div>
          )}
          <div className="text-xs text-muted-foreground tabular-nums">
            {focus.latitude.toFixed(6)}, {focus.longitude.toFixed(6)}
          </div>
          <CopyButton value={`${focus.latitude.toFixed(6)}, ${focus.longitude.toFixed(6)}`} />
        </div>
      </Popup>
    </Marker>
  );
}

// Pin-drop listener: when the toggle is on, a single click drops a gold pin
// at the click location. Off → clicks fall through to normal map behavior
// (pan, marker popups). Kept as a child of MapContainer so it can read the
// latest `enabled` value without remounting useMapEvents.
function PinDropListener({
  enabled,
  onDrop,
}: {
  enabled: boolean;
  onDrop: (pin: ManualPin) => void;
}) {
  useMapEvents({
    click: (e) => {
      if (!enabled) return;
      onDrop({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
  });
  return null;
}

function ManualPinMarker({
  pin,
  onClear,
}: {
  pin: ManualPin | null;
  onClear: () => void;
}) {
  const markerRef = React.useRef<L.Marker | null>(null);
  React.useEffect(() => {
    if (!pin || !markerRef.current) return;
    const m = markerRef.current;
    const t = setTimeout(() => m.openPopup(), 50);
    return () => clearTimeout(t);
  }, [pin]);
  if (!pin) return null;
  const coords = `${pin.lat.toFixed(6)}, ${pin.lon.toFixed(6)}`;
  return (
    <Marker
      key={`${pin.lat}-${pin.lon}`}
      ref={markerRef}
      position={[pin.lat, pin.lon]}
      icon={manualPinIcon}
    >
      <Popup>
        <div className="space-y-1.5 min-w-[200px]">
          <div className="font-semibold text-sm">Manual pin</div>
          <div className="text-xs text-muted-foreground tabular-nums">{coords}</div>
          <div className="flex items-center gap-1.5">
            <CopyButton value={coords} />
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Clear
            </button>
          </div>
        </div>
      </Popup>
    </Marker>
  );
}

export default function MapView({
  focus,
  focusVersion,
  mileposts,
  onZoomChange,
  pinDropMode,
  manualPin,
  onManualPinDrop,
  onClearManualPin,
}: Props) {
  return (
    <MapContainer
      center={WA_CENTER}
      zoom={WA_DEFAULT_ZOOM}
      minZoom={7}
      maxZoom={18}
      maxBounds={WA_BOUNDS}
      maxBoundsViscosity={1.0}
      worldCopyJump={false}
      className={`h-screen w-screen${pinDropMode ? ' cursor-crosshair' : ''}`}
      preferCanvas
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        noWrap
      />
      <MilepostsLayer enabled={mileposts} onZoomChange={onZoomChange} />
      <FocusFlyer focus={focus} version={focusVersion} />
      <FocusMarker focus={focus} version={focusVersion} />
      <PinDropListener enabled={pinDropMode} onDrop={onManualPinDrop} />
      <ManualPinMarker pin={manualPin} onClear={onClearManualPin} />
    </MapContainer>
  );
}
