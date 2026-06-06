/**
 * HotShotProvider — dedicated expedited ground driver. Faster mobilisation and
 * speed than a standard courier, at a premium. The router prefers it over a
 * courier when its earlier ETA justifies the cost.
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
  id: "hot-shot",
  kind: "hot_shot",
  speedKmh: 95,
  baseHours: 1,
  costBase: 300,
  costPerKm: 2.1,
};

export class HotShotProvider implements FulfillmentProvider {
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
