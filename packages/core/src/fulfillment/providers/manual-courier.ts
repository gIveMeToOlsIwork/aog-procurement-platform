/**
 * ManualCourierProvider — the day-one provider. A booked courier; the cheapest
 * option, fine for shorter hops. Ships value immediately, before any autonomy.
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
  id: "manual-courier",
  kind: "manual_courier",
  speedKmh: 70,
  baseHours: 2,
  costBase: 150,
  costPerKm: 1.2,
};

export class ManualCourierProvider implements FulfillmentProvider {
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
  async cancel(_handle: DispatchHandle): Promise<void> {
    /* booking cancellation is a no-op in the simulation */
  }
}
