"use client";

/**
 * MapPanel — shared client chrome for the dashboard map panels (FleetMap /
 * LogisticsMap). Client-side because Leaflet only exists in the browser:
 * leaflet touches `document` at import time, so everything that pulls it in
 * loads inside a next/dynamic ssr:false factory (allowed here because this
 * file is itself a client component). The two panels stay declarative —
 * glyph markers and lines in, frosted glass panel out.
 *
 * Also owns the /api/map poller: one module-scope store shared by every
 * subscribed panel, so both maps ride a single request per cycle. Polls every
 * 150s and pauses while the tab is hidden (OpenSky credit budget — the server
 * holds its own 120s cache in front of OpenSky, so this is belt and braces).
 */

import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import dynamic from "next/dynamic";
import type { FleetMapPayload } from "@/lib/fleet-map";
import "leaflet/dist/leaflet.css";
import "./maps.css";

// --- Shared /api/map poller --------------------------------------------------

const POLL_MS = 150_000;

export type MapData = {
  payload: FleetMapPayload | null; // null until the first fetch lands
  failed: boolean; // last fetch errored (payload may still hold stale data)
};

const EMPTY: MapData = { payload: null, failed: false };
let snapshot: MapData = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let fetchedAt = 0;

function emit() {
  for (const listener of listeners) listener();
}

async function refresh() {
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("/api/map", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    snapshot = { payload: (await res.json()) as FleetMapPayload, failed: false };
    fetchedAt = Date.now();
  } catch {
    // Keep the last good payload on screen; the panels surface "failed".
    snapshot = { payload: snapshot.payload, failed: true };
  } finally {
    inFlight = false;
    emit();
  }
}

function onVisibility() {
  // Ticks are skipped while hidden; catch up as soon as the tab returns.
  if (!document.hidden && Date.now() - fetchedAt >= POLL_MS) void refresh();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", onVisibility);
    timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, POLL_MS);
    if (Date.now() - fetchedAt >= POLL_MS) void refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
  };
}

/**
 * Subscribe to the shared fleet-map payload (one poller for all panels).
 * `initial` is the server-fetched payload page.tsx passes down: it seeds the
 * store so first paint shows data without waiting for the client fetch, and
 * counts as a fresh fetch so the poller takes over one full cycle later.
 */
export function useFleetMapData(initial?: FleetMapPayload | null): MapData {
  // Stable per `initial` so getServerSnapshot returns the same object on every
  // SSR/hydration pass (React requires the server snapshot to be cached).
  const seeded = useMemo<MapData>(
    () => (initial ? { payload: initial, failed: false } : EMPTY),
    [initial],
  );
  // Seed exactly once, before the subscriber's catch-up fetch can fire. A
  // second panel (or a strict-mode double render) sees a non-EMPTY snapshot
  // and skips; a snapshot from a real fetch is never overwritten.
  if (initial && snapshot === EMPTY) {
    snapshot = seeded;
    fetchedAt = Date.now();
  }
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => seeded, // SSR snapshot: the server payload when seeded, else loading
  );
}

/** "HH:MM" for the tiny "updated …" note. */
export function updatedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// --- Canvas primitives ---------------------------------------------------------

/** A Leaflet divIcon marker described as data — html is trusted markup built
 *  only from our own glyphs and maps.css classes, never from payload strings
 *  (labels travel via `title`, rendered safely as a React tooltip). */
export type CanvasMarker = {
  id: string;
  lat: number;
  lon: number;
  html: string;
  size: number; // square icon box, centred on the position
  title?: string; // tooltip text
  zIndexOffset?: number;
};

export type CanvasLine = {
  id: string;
  from: [number, number];
  to: [number, number];
  color: string; // literal colour — SVG stroke attributes cannot resolve CSS vars
  dashArray?: string;
  weight?: number;
  opacity?: number;
};

export type LegendItem = { glyph: ReactNode; label: string };

// Continental-US fallback view for when there is nothing to fit.
const US_CENTER: [number, number] = [39.5, -98.35];
const US_ZOOM = 4;

type CanvasProps = {
  markers: CanvasMarker[];
  lines: CanvasLine[];
  fitPoints: [number, number][];
};

// All Leaflet/react-leaflet code loads here, client-only.
const LeafletCanvas = dynamic(
  async () => {
    const [leafletMod, { MapContainer, TileLayer, Marker, Polyline, Tooltip, useMap }] =
      await Promise.all([import("leaflet"), import("react-leaflet")]);
    // leaflet ships CJS; depending on the bundler the namespace arrives as the
    // module itself or under .default — accept either.
    const L = leafletMod.default ?? leafletMod;

    /** Re-fit whenever the set of plotted points changes (not on every render,
     *  so a user's pan/zoom survives no-op polls). */
    function FitBounds({ points }: { points: [number, number][] }) {
      const map = useMap();
      const fitKey = points.map((p) => p.join(",")).join(";");
      useEffect(() => {
        if (points.length === 0) {
          map.setView(US_CENTER, US_ZOOM, { animate: false });
        } else {
          map.fitBounds(L.latLngBounds(points).pad(0.25), { maxZoom: 9, animate: false });
        }
        // points is keyed by fitKey — same string, same points.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [map, fitKey]);
      return null;
    }

    return function Canvas({ markers, lines, fitPoints }: CanvasProps) {
      return (
        <MapContainer
          center={US_CENTER}
          zoom={US_ZOOM}
          className="map-canvas"
          scrollWheelZoom={false} // the dashboard scrolls past the panel; no scroll-jacking
          worldCopyJump
        >
          <TileLayer
            // Dark CARTO basemap, dimmed + contrast-boosted in maps.css so it
            // reads as part of the glass rather than a foreign bright slab.
            url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
            subdomains="abcd"
            maxZoom={19}
          />
          {lines.map((l) => (
            <Polyline
              key={l.id}
              positions={[l.from, l.to]}
              pathOptions={{
                color: l.color,
                weight: l.weight ?? 2,
                opacity: l.opacity ?? 0.8,
                dashArray: l.dashArray,
              }}
            />
          ))}
          {markers.map((m) => (
            <Marker
              key={m.id}
              position={[m.lat, m.lon]}
              zIndexOffset={m.zIndexOffset ?? 0}
              icon={L.divIcon({
                html: m.html,
                className: "map-divicon",
                iconSize: [m.size, m.size],
                iconAnchor: [m.size / 2, m.size / 2],
              })}
            >
              {m.title ? (
                <Tooltip direction="top" offset={[0, -(m.size / 2 + 2)]}>
                  {m.title}
                </Tooltip>
              ) : null}
            </Marker>
          ))}
          <FitBounds points={fitPoints} />
        </MapContainer>
      );
    };
  },
  {
    ssr: false,
    loading: () => <div className="map-placeholder small muted">loading map…</div>,
  },
);

// --- Panel chrome ----------------------------------------------------------------

/**
 * One frosted-glass map panel: title row with a tiny status note, a compact
 * legend of glyph chips, and the Leaflet canvas edge-to-edge below (the .card
 * gets padding 0 + overflow hidden, same as the table cards).
 */
export function MapPanel({
  title,
  statusNote,
  legend,
  markers,
  lines = [],
  emptyNote,
  loading = false,
}: {
  title: string;
  statusNote: string;
  legend: LegendItem[];
  markers: CanvasMarker[];
  lines?: CanvasLine[];
  /** Overlay chip when data has loaded but there is nothing to plot. */
  emptyNote?: string | null;
  /** True until the first payload lands — shows a placeholder, not a crash. */
  loading?: boolean;
}) {
  const fitPoints = useMemo<[number, number][]>(
    () => [
      ...markers.map((m): [number, number] => [m.lat, m.lon]),
      ...lines.flatMap((l): [number, number][] => [l.from, l.to]),
    ],
    [markers, lines],
  );

  return (
    <div className="card map-card" style={{ padding: 0, overflow: "hidden" }}>
      <div className="map-head">
        <div className="row between" style={{ flexWrap: "nowrap" }}>
          <strong>{title}</strong>
          <span className="small muted map-status">{statusNote}</span>
        </div>
        <div className="map-legend">
          {legend.map((item) => (
            <span key={item.label} className="map-chip">
              <span className="map-chip-glyph">{item.glyph}</span>
              {item.label}
            </span>
          ))}
        </div>
      </div>
      <div className="map-viewport">
        {loading ? (
          <div className="map-placeholder small muted">loading map data…</div>
        ) : (
          <>
            <LeafletCanvas markers={markers} lines={lines} fitPoints={fitPoints} />
            {emptyNote ? (
              <div className="map-empty">
                <span>{emptyNote}</span>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
