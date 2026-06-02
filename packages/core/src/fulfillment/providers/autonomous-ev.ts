/**
 * AutonomousEVProvider — the future the platform is designed to absorb without a
 * rewrite. Same interface as a human courier; custody/telemetry come from the
 * vehicle instead of a person.
 *
 * STATUS: stub (Phase 3, see docs/ROADMAP.md). Intentionally present now to prove
 * the interface accommodates autonomy as "just another provider".
 *
 * Real-world gates (why this is Phase 3, not the MVP):
 *  - Regulatory: road-autonomy approval varies by jurisdiction.
 *  - Payload/range: covers a subset of AOG parts → multi-provider routing is permanent.
 *  - Custody: an unattended vehicle must not break the airworthiness paper/seal chain.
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

export class AutonomousEVProvider implements FulfillmentProvider {
  readonly id = "autonomous-ev";
  readonly kind: ProviderKind = "autonomous_ev";

  async quote(_request: DispatchRequest): Promise<DispatchQuote> {
    // Future: call vendor autonomy API; return feasible:false when payload/range/
    // regulatory constraints aren't met so the router falls back to another provider.
    throw new Error("not implemented (Phase 3)");
  }

  async dispatch(_order: DispatchOrder): Promise<DispatchHandle> {
    throw new Error("not implemented (Phase 3)");
  }

  async track(_handle: DispatchHandle): Promise<DispatchStatus> {
    // Future: custody derived from vehicle telemetry + tamper/seal sensors.
    throw new Error("not implemented (Phase 3)");
  }

  async cancel(_handle: DispatchHandle): Promise<void> {
    throw new Error("not implemented (Phase 3)");
  }
}
