/**
 * DroneProvider — the other future provider, now live (Phase 3). Ideal for
 * small/light AOG parts to rural bases; gated by payload, range, and drone BVLOS
 * (beyond visual line of sight) authorisation per jurisdiction. Same interface
 * and telemetry-driven custody as the autonomous EV (see `_autonomy.ts`); only
 * the params and the required authorisation differ.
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
import { type ApprovedRegion, DEFAULT_APPROVED_REGIONS } from "../regulatory.ts";
import { type AutonomyParams, AutonomyFleet, autonomyQuote } from "./_autonomy.ts";

const PARAMS: AutonomyParams = {
  id: "drone",
  kind: "drone",
  rangeKm: 120,
  payloadKg: 5,
  speedKmh: 110,
  costBase: 30,
  costPerKm: 0.3,
  authorisation: "bvlos",
  authorisationLabel: "BVLOS authorisation",
};

export class DroneProvider implements FulfillmentProvider {
  readonly id = PARAMS.id;
  readonly kind: ProviderKind = PARAMS.kind;
  private readonly fleet = new AutonomyFleet(PARAMS);
  private readonly regions: readonly ApprovedRegion[];

  constructor(regions: readonly ApprovedRegion[] = DEFAULT_APPROVED_REGIONS) {
    this.regions = regions;
  }

  async quote(request: DispatchRequest): Promise<DispatchQuote> {
    return autonomyQuote(PARAMS, this.regions, request);
  }
  async dispatch(order: DispatchOrder): Promise<DispatchHandle> {
    return this.fleet.dispatch(order);
  }
  async track(handle: DispatchHandle): Promise<DispatchStatus> {
    return this.fleet.track(handle);
  }
  async cancel(handle: DispatchHandle): Promise<void> {
    this.fleet.cancel(handle);
  }
}
