"use client";

/**
 * FleetMap — HEMS rotor + fixed-wing EMS aircraft over their home bases, with
 * the live OpenSky overlay when the integration is configured. Client-side
 * because it renders Leaflet (via MapPanel) and consumes the shared /api/map
 * poller. With OpenSky gated (openskyLive:false) every airframe still renders,
 * parked at base, under a "positions unavailable" note — same graceful
 * degradation as the weather badges.
 */

import { useMemo } from "react";
import type { FleetMapPayload, MapAircraft, MapBase } from "@/lib/fleet-map";
import {
  MapPanel,
  updatedAt,
  useFleetMapData,
  type CanvasMarker,
  type LegendItem,
} from "./MapPanel";

const HELI_GLYPH = "✚"; // rotor cross
const FW_GLYPH = "▲"; // points north at 0°, rotated to headingDeg when live

const LEGEND: LegendItem[] = [
  { glyph: <span>{HELI_GLYPH}</span>, label: "HEMS rotor" },
  { glyph: <span>{FW_GLYPH}</span>, label: "fixed-wing EMS" },
  { glyph: <span className="chip-ring" />, label: "base · ring = flight category" },
  { glyph: <span className="chip-live" />, label: "live transponder" },
  { glyph: <span style={{ color: "var(--aog)" }}>{HELI_GLYPH}</span>, label: "AOG grounded" },
];

/** An open AOG event (or any grounded/maintenance status) outranks the
 *  transponder for colour. */
const isGrounded = (status: string) => /aog|ground|maint/i.test(status);

/**
 * Parked aircraft share their base's exact coordinates; spread co-located
 * airframes around a small ring (~2–3 nm) so three helicopters on one pad
 * don't collapse into a single marker. Live positions are never moved.
 */
function plotPositions(aircraft: MapAircraft[]): Map<string, [number, number]> {
  const groups = new Map<string, MapAircraft[]>();
  for (const a of aircraft) {
    const key = a.live ? `live:${a.tail}` : `${a.lat.toFixed(4)},${a.lon.toFixed(4)}`;
    const group = groups.get(key);
    if (group) group.push(a);
    else groups.set(key, [a]);
  }
  const plotted = new Map<string, [number, number]>();
  const RING = 0.045; // degrees latitude
  for (const group of groups.values()) {
    if (group.length === 1) {
      plotted.set(group[0].tail, [group[0].lat, group[0].lon]);
      continue;
    }
    group.forEach((a, i) => {
      const theta = (2 * Math.PI * i) / group.length;
      plotted.set(a.tail, [
        a.lat + RING * Math.cos(theta),
        a.lon + (RING * Math.sin(theta)) / Math.cos((a.lat * Math.PI) / 180),
      ]);
    });
  }
  return plotted;
}

function baseMarker(b: MapBase): CanvasMarker {
  // Tint the base ring by flight category (green VFR → red LIFR); details in
  // the tooltip. Falls back to the neutral ring + "wx unavailable" when gated.
  const wxClass = b.wxCategory ? ` wx-${b.wxCategory.toLowerCase()}` : "";
  const title = [
    `${b.name} (${b.code})`,
    b.wxCategory ? `${b.wxCategory} · ${b.wxSummary}` : "wx unavailable",
  ].join(" · ");
  return {
    id: `base:${b.code}`,
    lat: b.lat,
    lon: b.lon,
    html: `<span class="mk-base${wxClass}"></span>`,
    size: 15,
    title,
    zIndexOffset: 0,
  };
}

function aircraftMarker(a: MapAircraft, [lat, lon]: [number, number]): CanvasMarker {
  const heli = a.category === "HELI";
  const classes = [
    "mk-air",
    heli ? "mk-heli" : "mk-fw",
    a.live ? "mk-live" : "",
    isGrounded(a.status) ? "mk-aog" : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Rotate the fixed-wing glyph to the live track; a rotor cross reads the
  // same at any angle, so helicopters stay upright.
  const rotate =
    !heli && a.live && a.headingDeg != null
      ? ` style="transform: rotate(${Math.round(a.headingDeg)}deg)"`
      : "";
  const title = [
    `${a.tail} · ${heli ? "rotor" : "fixed-wing"} · ${a.status}`,
    a.live && a.groundSpeedKt != null ? `${Math.round(a.groundSpeedKt)} kt` : null,
    a.live && a.altitudeFt != null ? `${Math.round(a.altitudeFt).toLocaleString()} ft` : null,
    !a.live ? a.baseCode : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    id: `ac:${a.tail}`,
    lat,
    lon,
    html: `<span class="${classes}"${rotate}>${heli ? HELI_GLYPH : FW_GLYPH}</span>`,
    size: 22,
    title,
    zIndexOffset: a.live ? 200 : 100,
  };
}

export function FleetMap({ initialData }: { initialData?: FleetMapPayload | null } = {}) {
  const { payload, failed } = useFleetMapData(initialData);

  const markers = useMemo<CanvasMarker[]>(() => {
    if (!payload) return [];
    // Category guard per contract — only HEMS rotor + fixed-wing EMS plot here.
    const fleet = payload.aircraft.filter(
      (a) => a.category === "HELI" || a.category === "FIXED_WING",
    );
    const positions = plotPositions(fleet);
    return [
      ...payload.bases.map(baseMarker),
      ...fleet.map((a) => aircraftMarker(a, positions.get(a.tail) ?? [a.lat, a.lon])),
    ];
  }, [payload]);

  const statusNote = !payload
    ? failed
      ? "data unavailable"
      : "loading…"
    : failed
      ? "refresh failed · showing last data"
      : payload.openskyLive
        ? `live · updated ${updatedAt(payload.generatedAt)}`
        : "positions unavailable";

  return (
    <MapPanel
      title="Fleet"
      statusNote={statusNote}
      legend={LEGEND}
      markers={markers}
      loading={!payload && !failed}
      emptyNote={
        payload && markers.length === 0 ? "No bases or aircraft with coordinates yet" : null
      }
    />
  );
}

export default FleetMap;
