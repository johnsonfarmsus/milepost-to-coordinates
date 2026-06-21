'use client';

import dynamic from 'next/dynamic';
import * as React from 'react';
import SearchPanel from '@/components/search/SearchPanel';
import { ErrorBoundary } from '@/components/error-boundary';
import type { FocusPin, ManualPin } from '@/components/map/MapView';
import { MILEPOST_MIN_ZOOM, WA_DEFAULT_ZOOM } from '@/lib/wa-bounds';

// Leaflet relies on `window`, so the map must be loaded client-side only.
const MapView = dynamic(() => import('@/components/map/MapView'), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen w-screen items-center justify-center bg-slate-100 text-sm text-muted-foreground">
      Loading map…
    </div>
  ),
});

export default function MapShell() {
  const [focus, setFocus] = React.useState<FocusPin | null>(null);
  const [version, setVersion] = React.useState(0);
  const [mileposts, setMileposts] = React.useState(true);
  const [zoom, setZoom] = React.useState(WA_DEFAULT_ZOOM);
  const [pinDropMode, setPinDropMode] = React.useState(false);
  const [manualPin, setManualPin] = React.useState<ManualPin | null>(null);

  const handleFocus = React.useCallback((pin: FocusPin) => {
    setFocus(pin);
    setVersion((v) => v + 1);
  }, []);

  const handleManualPinDrop = React.useCallback((pin: ManualPin) => {
    setManualPin(pin);
    // One-shot: dropping a pin exits drop mode so the dispatcher's next
    // click pans the map instead of replacing the pin they just placed.
    setPinDropMode(false);
  }, []);

  const handleClearManualPin = React.useCallback(() => {
    setManualPin(null);
  }, []);

  return (
    <main className="relative h-screen w-screen overflow-hidden">
      <MapView
        focus={focus}
        focusVersion={version}
        mileposts={mileposts}
        onZoomChange={setZoom}
        pinDropMode={pinDropMode}
        manualPin={manualPin}
        onManualPinDrop={handleManualPinDrop}
        onClearManualPin={handleClearManualPin}
      />
      <ErrorBoundary>
        <SearchPanel
          onFocus={handleFocus}
          mileposts={mileposts}
          onMilepostsChange={setMileposts}
          zoom={zoom}
          milepostMinZoom={MILEPOST_MIN_ZOOM}
          pinDropMode={pinDropMode}
          onPinDropModeChange={setPinDropMode}
          manualPin={manualPin}
          onClearManualPin={handleClearManualPin}
        />
      </ErrorBoundary>
    </main>
  );
}
