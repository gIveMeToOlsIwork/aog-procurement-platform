/**
 * Shared simulation for the autonomous providers (EV, drone). Mirrors
 * `_simulated.ts` for the human-driven modes, but with the two things autonomy
 * changes (see docs/ROADMAP.md Phase 3):
 *
 *  1. **Regulatory gating** — feasibility depends on per-jurisdiction approval
 *     (road autonomy / drone BVLOS), not just range and payload.
 *  2. **Telemetry-driven custody** — there is no human courier to vouch for the
 *     part, so custody events are emitted by the *vehicle* itself. The fleet
 *     keeps each dispatched job and `track()` derives position + custody from
 *     telemetry, the way a real vendor autonomy API is polled by reference.
 */

import type {
  DispatchHandle,
  DispatchOrder,
  DispatchQuote,
  DispatchRequest,
  DispatchStatus,
  CustodyEvent,
} from "../provider.ts";
import type { GeoPoint, ProviderKind } from "../../domain/types.ts";
import { haversineKm } from "../../util/geo.ts";
import { type ApprovedRegion, type Authorisation, isAuthorised } from "../regulatory.ts";

export interface AutonomyParams {
  id: string;
  kind: ProviderKind;
  /** Single-charge / single-flight range in km. */
  rangeKm: number;
  /** Max cargo mass in kg. */
  payloadKg: number;
  /** Cruise speed in km/h. */
  speedKmh: number;
  costBase: number;
  costPerKm: number;
  /** The regulatory authorisation this mode needs to operate a corridor. */
  authorisation: Authorisation;
  /** Human-readable name for the missing-approval reason. */
  authorisationLabel: string;
}

/** Linear interpolation between two points — adequate telemetry for the sim. */
function lerp(a: GeoPoint, b: GeoPoint, t: number): GeoPoint {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/**
 * Quote against physics *and* law. Range/payload are hard physical limits;
 * regulatory approval is the per-jurisdiction Phase-3 gate. A quote is feasible
 * only when all three pass.
 */
export function autonomyQuote(
  p: AutonomyParams,
  regions: readonly ApprovedRegion[],
  request: DispatchRequest,
  now: Date = new Date(),
): DispatchQuote {
  // Dangerous goods bar the unattended autonomous modes outright: a drone can't
  // carry DG, and an autonomous EV has no human custodian to manage a DG
  // incident (see this file's header on telemetry-only custody). DG routes to a
  // human-attended ground mode or a cargo charter instead.
  if (request.part.hazmat) {
    return {
      providerId: p.id,
      kind: p.kind,
      feasible: false,
      reason: "Dangerous goods — no autonomous handling (needs human-attended transport)",
    };
  }
  const km = haversineKm(request.origin, request.destination);
  if (km > p.rangeKm) {
    return { providerId: p.id, kind: p.kind, feasible: false, reason: `Beyond ${p.rangeKm} km range` };
  }
  // Unknown weight fails CLOSED: never load an unweighed part onto a payload-
  // limited autonomous vehicle on the optimistic assumption that it is light.
  if (request.part.weightKg == null) {
    return { providerId: p.id, kind: p.kind, feasible: false, reason: "Weight unknown — autonomy not cleared" };
  }
  if (request.part.weightKg > p.payloadKg) {
    return { providerId: p.id, kind: p.kind, feasible: false, reason: `Exceeds ${p.payloadKg} kg payload` };
  }
  const eta = new Date(now.getTime() + (km / p.speedKmh) * 3_600_000);
  if (!isAuthorised(p.authorisation, [request.origin, request.destination], regions)) {
    return {
      providerId: p.id,
      kind: p.kind,
      feasible: false,
      estimatedArrival: eta,
      reason: `No ${p.authorisationLabel} for this jurisdiction`,
    };
  }
  return {
    providerId: p.id,
    kind: p.kind,
    feasible: true,
    estimatedArrival: eta,
    costEstimate: Math.round(p.costBase + p.costPerKm * km),
  };
}

interface TelemetryJob {
  origin: GeoPoint;
  destination: GeoPoint;
  dispatchedAt: Date;
  etaAt: Date;
  ref: string;
  cancelledAt?: Date;
}

/**
 * The vendor fleet, simulated. Holds dispatched jobs in memory and answers
 * `track()` by reference — exactly the shape of a real autonomy API where you
 * dispatch, get a vehicle reference, and poll telemetry against it.
 */
export class AutonomyFleet {
  private readonly jobs = new Map<string, TelemetryJob>();
  private readonly params: AutonomyParams;

  constructor(params: AutonomyParams) {
    this.params = params;
  }

  dispatch(order: DispatchOrder, now: Date = new Date()): DispatchHandle {
    const km = haversineKm(order.origin, order.destination);
    const etaAt = new Date(now.getTime() + (km / this.params.speedKmh) * 3_600_000);
    const ref = `${this.params.kind.toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    this.jobs.set(ref, { origin: order.origin, destination: order.destination, dispatchedAt: now, etaAt, ref });
    return { providerId: this.params.id, externalRef: ref, dispatchedAt: now, etaAt };
  }

  track(handle: DispatchHandle, now: Date = new Date()): DispatchStatus {
    const job = this.jobs.get(handle.externalRef);
    // Unknown reference: degrade to a time-only view (no telemetry to report).
    if (!job) {
      const state = now.getTime() >= handle.etaAt.getTime() ? "delivered" : "in_transit";
      return { state, custody: [] };
    }

    const vehicle = `${this.params.kind === "drone" ? "Drone" : "Autonomous EV"} ${job.ref}`;
    const custody: CustodyEvent[] = [
      { at: job.dispatchedAt, holder: vehicle, note: "Cargo secured; seal verified by onboard sensor" },
    ];

    if (job.cancelledAt) {
      custody.push({ at: job.cancelledAt, holder: vehicle, note: "Mission aborted; returning to hub" });
      return { state: "cancelled", location: job.origin, custody };
    }

    const span = job.etaAt.getTime() - job.dispatchedAt.getTime();
    const fraction = span <= 0 ? 1 : (now.getTime() - job.dispatchedAt.getTime()) / span;

    if (fraction >= 1) {
      custody.push({ at: job.etaAt, holder: vehicle, note: "Telemetry: in transit, seal intact" });
      custody.push({ at: job.etaAt, holder: "Base receiving", note: "Arrived at base; custody transferred to receiving" });
      return { state: "delivered", location: job.destination, custody };
    }
    if (fraction > 0) {
      const location = lerp(job.origin, job.destination, fraction);
      custody.push({
        at: now,
        holder: vehicle,
        note: `Telemetry: ${Math.round(fraction * 100)}% en route, seal intact`,
      });
      return { state: "in_transit", location, custody };
    }
    return { state: "dispatched", location: job.origin, custody };
  }

  cancel(handle: DispatchHandle, now: Date = new Date()): void {
    const job = this.jobs.get(handle.externalRef);
    if (job && !job.cancelledAt) job.cancelledAt = now;
  }
}
