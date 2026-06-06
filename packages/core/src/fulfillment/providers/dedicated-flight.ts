/**
 * DedicatedFlightProvider — chartered flight for long-haul AOG parts. Expensive
 * and slow to mobilise, but its cruise speed wins on long distances where ground
 * options would take a day. The router naturally selects it when distance is high.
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
import { type GroundParams, groundDispatch, groundQuote, groundTrack } from "./_simulated.ts";

const PARAMS: GroundParams = {
  id: "dedicated-flight",
  kind: "dedicated_flight",
  speedKmh: 250,
  baseHours: 3,
  costBase: 2500,
  costPerKm: 5,
};

export class DedicatedFlightProvider implements FulfillmentProvider {
  readonly id = PARAMS.id;
  readonly kind: ProviderKind = PARAMS.kind;

  async quote(request: DispatchRequest): Promise<DispatchQuote> {
    return groundQuote(PARAMS, request);
  }
  async dispatch(order: DispatchOrder): Promise<DispatchHandle> {
    return groundDispatch(PARAMS, order);
  }
  async track(handle: DispatchHandle): Promise<DispatchStatus> {
    return groundTrack(handle);
  }
  async cancel(_handle: DispatchHandle): Promise<void> {}
}
