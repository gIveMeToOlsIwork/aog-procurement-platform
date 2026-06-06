/**
 * AutonomousEVProvider — the future the platform is designed to absorb without a
 * rewrite. Same interface as a human courier; custody/telemetry would come from
 * the vehicle instead of a person.
 *
 * It already participates in routing: `quote()` evaluates range/payload and
 * returns a real ETA — but reports `feasible: false` while the capability is
 * gated (Phase 3, see docs/ROADMAP.md). When it goes operational, flip the gate;
 * nothing else in the router changes.
 */

import type {
  DispatchHandle,
  DispatchOrder,
  DispatchQuote,
  DispatchRequest,
  DispatchStatus,
  FulfillmentProvider,
} from "../provider.ts";
import type { ProviderKind } from "../../domain/types.ts";
import { haversineKm } from "../../util/geo.ts";

const RANGE_KM = 300; // single-charge range
const PAYLOAD_KG = 50;
const SPEED_KMH = 80;
const OPERATIONAL = false; // Phase 3 gate — regulatory approval per jurisdiction

export class AutonomousEVProvider implements FulfillmentProvider {
  readonly id = "autonomous-ev";
  readonly kind: ProviderKind = "autonomous_ev";

  async quote(request: DispatchRequest): Promise<DispatchQuote> {
    const km = haversineKm(request.origin, request.destination);
    if (km > RANGE_KM) {
      return { providerId: this.id, kind: this.kind, feasible: false, reason: `Beyond ${RANGE_KM} km range` };
    }
    if ((request.part.weightKg ?? 0) > PAYLOAD_KG) {
      return { providerId: this.id, kind: this.kind, feasible: false, reason: `Exceeds ${PAYLOAD_KG} kg payload` };
    }
    const eta = new Date(Date.now() + (km / SPEED_KMH) * 3_600_000);
    if (!OPERATIONAL) {
      return {
        providerId: this.id,
        kind: this.kind,
        feasible: false,
        estimatedArrival: eta,
        reason: "Phase 3 — pending road-autonomy approval in region",
      };
    }
    return { providerId: this.id, kind: this.kind, feasible: true, estimatedArrival: eta, costEstimate: Math.round(40 + 0.4 * km) };
  }

  async dispatch(_order: DispatchOrder): Promise<DispatchHandle> {
    throw new Error("AutonomousEVProvider not operational (Phase 3)");
  }
  async track(_handle: DispatchHandle): Promise<DispatchStatus> {
    throw new Error("AutonomousEVProvider not operational (Phase 3)");
  }
  async cancel(_handle: DispatchHandle): Promise<void> {}
}
