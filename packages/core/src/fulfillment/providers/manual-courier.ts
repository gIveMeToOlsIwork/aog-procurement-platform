/**
 * ManualCourierProvider — the day-one provider. A human books a courier; status
 * is entered/polled manually. Ships value immediately, before any autonomy.
 *
 * STATUS: stub. Methods throw until Phase 1 (see docs/ROADMAP.md).
 */

import type {
  DispatchHandle,
  DispatchOrder,
  DispatchQuote,
  DispatchRequest,
  DispatchStatus,
  FulfillmentProvider,
} from "../provider.js";
import type { ProviderKind } from "../../domain/types.js";

export class ManualCourierProvider implements FulfillmentProvider {
  readonly id = "manual-courier";
  readonly kind: ProviderKind = "manual_courier";

  async quote(_request: DispatchRequest): Promise<DispatchQuote> {
    throw new Error("not implemented (Phase 1)");
  }

  async dispatch(_order: DispatchOrder): Promise<DispatchHandle> {
    throw new Error("not implemented (Phase 1)");
  }

  async track(_handle: DispatchHandle): Promise<DispatchStatus> {
    throw new Error("not implemented (Phase 1)");
  }

  async cancel(_handle: DispatchHandle): Promise<void> {
    throw new Error("not implemented (Phase 1)");
  }
}
