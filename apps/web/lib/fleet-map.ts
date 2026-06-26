/**
 * Server data layer for the dashboard fleet map.
 *
 * One call, one payload: bases, aircraft (with a live OpenSky overlay), and
 * moving dispatch legs. The Prisma reads run fresh on every request — they are
 * local and cheap. The OpenSky read is not: a states query costs ~4 credits
 * against the free tier's 4,000/day, so live positions are cached at module
 * scope for 120s (the same per-process idiom as the token cache in
 * opensky.ts). Worst case with dashboards open around the clock that is ~720
 * queries (~2,880 credits) a day, inside budget no matter how many viewers
 * poll.
 *
 * Gating mirrors opensky.ts: missing OPENSKY_* env means zero outbound calls,
 * openskyLive:false, and every aircraft renders parked at its home base. This
 * module never throws on the live path — the map always renders.
 */

import { prisma } from "@/lib/db";
import { getFleetStates, type LiveState } from "@/lib/opensky";
import { getBaseWeather, type FlightCategory } from "@/lib/weather";
import { PROVIDER_LABELS } from "@/lib/domain";
import { ORIGIN_HUB } from "@/lib/geo";

export type MapBase = {
  code: string;
  name: string;
  lat: number;
  lon: number;
  // Live flight category + a one-line conditions summary from NWS; null when a
  // base lacks coords or NWS is unavailable. HEMS launch decisions are weather-
  // gated, so the category rides onto the map where dispatchers read geography.
  wxCategory: FlightCategory | null;
  wxSummary: string | null;
};
export type MapAircraft = {
  tail: string;
  category: "HELI" | "FIXED_WING";
  baseCode: string;
  lat: number; // live position if transmitting, else home-base coords
  lon: number;
  live: boolean; // true only when OpenSky returned a current state
  headingDeg: number | null;
  groundSpeedKt: number | null;
  altitudeFt: number | null;
  status: string; // operational status from DB if available, else "parked"/"airborne"
};
export type MapLeg = {
  id: string;
  mode: string; // provider/courier kind, lowercase (e.g. "dedicated-flight", "hot-shot", "manual-courier", "drone", "autonomous-ev")
  status: string;
  from: { lat: number; lon: number; label: string };
  to: { lat: number; lon: number; label: string };
};
export type FleetMapPayload = {
  generatedAt: string; // ISO
  openskyLive: boolean; // false when OPENSKY_* env is unset or the fetch failed (map still renders, all aircraft at base)
  bases: MapBase[];
  aircraft: MapAircraft[];
  legs: MapLeg[];
};

// Only these statuses have a vehicle actually moving: QUOTED legs have not
// left yet, and the settled set (DELIVERED/FAILED/CANCELLED) has stopped.
const MOVING_DISPATCH_STATUSES = ["DISPATCHED", "IN_TRANSIT"];

// An aircraft with an unresolved AOG event is grounded regardless of what the
// transponder says about the airframe sitting on the pad.
const OPEN_AOG_STATUSES_EXCLUDED = ["RESOLVED", "CANCELLED"];

/**
 * All current airframes are rotorcraft (the FAA ingest only admits
 * typeAcft "6"), but the payload carries a category so fixed-wing can join
 * without a shape change. No schema field encodes it — the type string is the
 * only signal, so default HELI unless a known fixed-wing family appears.
 */
const FIXED_WING_HINTS =
  /\b(king ?air|pc-?12|pilatus|caravan|beech(craft)?|cessna|citation|learjet|kodiak)\b/i;

const categoryOf = (type: string): MapAircraft["category"] =>
  FIXED_WING_HINTS.test(type) ? "FIXED_WING" : "HELI";

// --- Live overlay cache ------------------------------------------------------

// 120s floor between successful OpenSky fetches, regardless of request
// volume. Module scope is per server process — the same granularity
// opensky.ts uses for the OAuth token, and the right one: each process pays
// for its own queries.
const LIVE_CACHE_MS = 120_000;
let cachedLive: { states: Map<string, LiveState>; expiresAt: number } | null = null;
// Concurrent cache misses (every viewer's poller plus Overview renders) share
// one in-flight fetch instead of each issuing their own OpenSky query.
let liveInFlight: Promise<Map<string, LiveState> | null> | null = null;

const getLiveOverlay = async (
  tails: string[],
): Promise<{ states: Map<string, LiveState>; live: boolean }> => {
  // Gating check up front (same env contract as opensky.ts) so openskyLive
  // honestly reports "integration off" rather than "nobody transmitting".
  if (!process.env.OPENSKY_CLIENT_ID || !process.env.OPENSKY_CLIENT_SECRET) {
    return { states: new Map(), live: false };
  }
  if (cachedLive && Date.now() < cachedLive.expiresAt) {
    return { states: cachedLive.states, live: true };
  }
  if (!liveInFlight) {
    liveInFlight = getFleetStates(tails)
      .then((states) => {
        // null means OpenSky itself failed (auth/HTTP/network). Not cached —
        // a transient failure should not gag the overlay for a full window.
        // An empty-but-ok map is genuine "nobody transmitting" and caches.
        if (states) cachedLive = { states, expiresAt: Date.now() + LIVE_CACHE_MS };
        return states;
      })
      .catch(() => {
        // getFleetStates is designed never to throw; belt and braces so the
        // map still renders bases-only if that guarantee ever slips.
        return null;
      })
      .finally(() => {
        liveInFlight = null;
      });
  }
  const states = await liveInFlight;
  return states ? { states, live: true } : { states: new Map(), live: false };
};

// --- Payload -------------------------------------------------------------------

export async function getFleetMapPayload(): Promise<FleetMapPayload> {
  const [baseRows, aircraftRows, legRows] = await Promise.all([
    prisma.base.findMany(),
    prisma.aircraft.findMany({
      include: {
        base: true,
        // One unresolved event is enough to mark the airframe grounded.
        aogEvents: {
          where: { status: { notIn: OPEN_AOG_STATUSES_EXCLUDED } },
          select: { id: true },
          take: 1,
        },
      },
    }),
    prisma.dispatchJob.findMany({
      where: { status: { in: MOVING_DISPATCH_STATUSES } },
      include: { destinationBase: true },
    }),
  ]);

  // OpenSky overlay and per-base weather fetched concurrently. Weather is keyed
  // by base code; getBaseWeather caches 5 min via the Next fetch cache, so
  // polling /api/map never multiplies NWS calls. Fail-soft to null per base.
  const [{ states, live: openskyLive }, weatherByBase] = await Promise.all([
    getLiveOverlay(aircraftRows.map((a) => a.tailNumber)),
    Promise.all(
      baseRows.map(
        async (b) =>
          [
            b.code,
            b.lat != null && b.lng != null ? await getBaseWeather(b.lat, b.lng) : null,
          ] as const,
      ),
    ).then((entries) => new Map(entries)),
  ]);

  // Base.lat/lng are nullable — coordless bases are skipped, never plotted at
  // (0,0). All three seeded bases carry coords, so this is schema hygiene.
  const bases: MapBase[] = [];
  for (const b of baseRows) {
    if (b.lat == null || b.lng == null) continue;
    const wx = weatherByBase.get(b.code) ?? null;
    bases.push({
      code: b.code,
      name: b.name,
      lat: b.lat,
      lon: b.lng,
      wxCategory: wx?.category ?? null,
      wxSummary: wx
        ? `${wx.conditions} · ceiling ${wx.ceilingFt ?? "unlimited"} ft · vis ${wx.visibilitySM ?? "—"} SM`
        : null,
    });
  }

  const aircraft: MapAircraft[] = [];
  for (const a of aircraftRows) {
    const state = states.get(a.tailNumber);
    const atBase = a.base.lat != null && a.base.lng != null;
    // No transponder state and no home coords means nowhere to plot — skip
    // silently rather than invent a position.
    if (!state && !atBase) continue;

    const grounded = a.aogEvents.length > 0;
    aircraft.push({
      tail: a.tailNumber,
      category: categoryOf(a.type),
      baseCode: a.base.code,
      lat: state ? state.lat : a.base.lat!,
      lon: state ? state.lng : a.base.lng!,
      live: Boolean(state),
      headingDeg: state ? state.trackDeg : null,
      groundSpeedKt: state ? state.groundSpeedKt : null,
      altitudeFt: state ? state.altitudeFt : null,
      // The DB has no aircraft status column; an open AOG event is the only
      // persisted operational signal, then the transponder decides.
      status: grounded ? "aog" : state && !state.onGround ? "airborne" : "parked",
    });
  }

  const legs: MapLeg[] = [];
  for (const job of legRows) {
    // providerKind is a free string in SQLite — same defensive filter as
    // network.ts, unknown kinds are dropped rather than rendered.
    if (!(job.providerKind in PROVIDER_LABELS)) continue;
    const dest = job.destinationBase;
    if (dest.lat == null || dest.lng == null) continue;

    legs.push({
      id: job.id,
      mode: job.providerKind.toLowerCase().replace(/_/g, "-"),
      status: job.status.toLowerCase().replace(/_/g, "-"),
      from: { lat: ORIGIN_HUB.lat, lon: ORIGIN_HUB.lng, label: ORIGIN_HUB.label },
      to: { lat: dest.lat, lon: dest.lng, label: dest.name },
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    openskyLive,
    bases,
    aircraft,
    legs,
  };
}
