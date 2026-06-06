/**
 * AutonomousEVProvider — the future the platform was designed to absorb without a
 * rewrite, now live (Phase 3). Same `FulfillmentProvider` interface as a human
 * courier; custody and position come from the vehicle's telemetry instead of a
 * person (see `_autonomy.ts`).
 *
 * It is no longer hard-gated: it quotes against range, payload, *and*
 * per-jurisdiction road-autonomy approval (see `regulatory.ts`). Where the
 * approval is held it returns a real, feasible quote and the router treats it as
 * just another provider; elsewhere it reports infeasible with the regulatory
 * reason. Nothing in the router changed — only the gate moved from a hard flag to
 * a jurisdiction check.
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
  id: "autonomous-ev",
  kind: "autonomous_ev",
  rangeKm: 300, // single-charge range
  payloadKg: 50,
  speedKmh: 80,
  costBase: 40,
  costPerKm: 0.4,
  authorisation: "road_autonomy",
  authorisationLabel: "road-autonomy approval",
};

export class AutonomousEVProvider implements FulfillmentProvider {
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
