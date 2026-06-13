"use client";

/**
 * LogisticsMap — active dispatch legs by mode: a from→to line per moving leg
 * (mode-coloured, dashed until in transit), a mode glyph at the midpoint, and
 * de-duplicated endpoint dots. Client-side because it renders Leaflet (via
 * MapPanel) and consumes the shared /api/map poller.
 */

import { useMemo } from "react";
import type { FleetMapPayload, MapLeg } from "@/lib/fleet-map";
import {
  MapPanel,
  updatedAt,
  useFleetMapData,
  type CanvasLine,
  type CanvasMarker,
  type LegendItem,
} from "./MapPanel";

/** Glyph + literal colour per provider kind (SVG strokes cannot resolve CSS
 *  vars, so status tokens are inlined: warn #ffd166, ok #00e5a0, accent-solid
 *  #00b8d9). Keys match the contract's lowercase hyphenated mode strings. */
const MODE_META: Record<string, { glyph: string; color: string; label: string }> = {
  "dedicated-flight": { glyph: "✈", color: "#8fd9ff", label: "dedicated flight" },
  "hot-shot": { glyph: "➤", color: "#ffd166", label: "hot-shot" },
  "manual-courier": { glyph: "●", color: "#e6f6ff", label: "manual courier" },
  drone: { glyph: "⬡", color: "#00e5a0", label: "drone" },
  "autonomous-ev": { glyph: "▣", color: "#00b8d9", label: "autonomous EV" },
};
const UNKNOWN_MODE = { glyph: "◆", color: "rgba(255,255,255,0.85)", label: "other" };

// All five modes always chart in the legend so an empty map still explains itself.
const LEGEND: LegendItem[] = Object.values(MODE_META).map((m) => ({
  glyph: <span style={{ color: m.color }}>{m.glyph}</span>,
  label: m.label,
}));

const metaFor = (mode: string) =>
  MODE_META[mode.toLowerCase().replace(/_/g, "-")] ?? UNKNOWN_MODE;

function legLine(leg: MapLeg): CanvasLine {
  const meta = metaFor(leg.mode);
  // Solid once the vehicle is rolling; dashed while dispatched but not yet
  // in transit (the server only ships moving statuses).
  const inTransit = leg.status === "in-transit";
  return {
    id: `line:${leg.id}`,
    from: [leg.from.lat, leg.from.lon],
    to: [leg.to.lat, leg.to.lon],
    color: meta.color,
    weight: 2,
    opacity: 0.8,
    dashArray: inTransit ? undefined : "6 6",
  };
}

function midpointMarker(leg: MapLeg): CanvasMarker {
  const meta = metaFor(leg.mode);
  return {
    id: `mid:${leg.id}`,
    lat: (leg.from.lat + leg.to.lat) / 2,
    lon: (leg.from.lon + leg.to.lon) / 2,
    html: `<span class="mk-mode" style="color:${meta.color}">${meta.glyph}</span>`,
    size: 20,
    title: `${meta.label} · ${leg.status} · ${leg.from.label} → ${leg.to.label}`,
    zIndexOffset: 100,
  };
}

export function LogisticsMap({ initialData }: { initialData?: FleetMapPayload | null } = {}) {
  const { payload, failed } = useFleetMapData(initialData);
  const legs = payload?.legs ?? [];

  const { markers, lines } = useMemo(() => {
    const lines = legs.map(legLine);
    const markers = legs.map(midpointMarker);
    // Endpoint dots, de-duplicated — every leg currently fans out from the
    // same parts hub, which needs one dot, not one per leg.
    const endpoints = new Map<string, CanvasMarker>();
    for (const leg of legs) {
      for (const end of [leg.from, leg.to]) {
        const key = `${end.lat.toFixed(4)},${end.lon.toFixed(4)}`;
        if (!endpoints.has(key)) {
          endpoints.set(key, {
            id: `ep:${key}`,
            lat: end.lat,
            lon: end.lon,
            html: '<span class="mk-dot"></span>',
            size: 9,
            title: end.label,
            zIndexOffset: 50,
          });
        }
      }
    }
    return { markers: [...markers, ...endpoints.values()], lines };
  }, [legs]);

  const statusNote = !payload
    ? failed
      ? "data unavailable"
      : "loading…"
    : failed
      ? "refresh failed · showing last data"
      : `${legs.length} leg${legs.length === 1 ? "" : "s"} in motion · updated ${updatedAt(
        payload.generatedAt,
      )}`;

  return (
    <MapPanel
      title="Logistics"
      statusNote={statusNote}
      legend={LEGEND}
      markers={markers}
      lines={lines}
      loading={!payload && !failed}
      emptyNote={payload && legs.length === 0 ? "No dispatch legs in motion" : null}
    />
  );
}

export default LogisticsMap;
