/**
 * DroneProvider — the other future provider. Great for small/light AOG parts to
 * rural bases, gated by payload and BVLOS (beyond visual line of sight) rules.
 * Like the autonomous EV it quotes but is not yet operational (Phase 3).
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

const RANGE_KM = 120;
const PAYLOAD_KG = 5;
const SPEED_KMH = 110;
const OPERATIONAL = false; // Phase 3 gate — BVLOS authorisation

export class DroneProvider implements FulfillmentProvider {
  readonly id = "drone";
  readonly kind: ProviderKind = "drone";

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
        reason: "Phase 3 — pending BVLOS authorisation",
      };
    }
    return { providerId: this.id, kind: this.kind, feasible: true, estimatedArrival: eta, costEstimate: Math.round(30 + 0.3 * km) };
  }

  async dispatch(_order: DispatchOrder): Promise<DispatchHandle> {
    throw new Error("DroneProvider not operational (Phase 3)");
  }
  async track(_handle: DispatchHandle): Promise<DispatchStatus> {
    throw new Error("DroneProvider not operational (Phase 3)");
  }
  async cancel(_handle: DispatchHandle): Promise<void> {}
}
