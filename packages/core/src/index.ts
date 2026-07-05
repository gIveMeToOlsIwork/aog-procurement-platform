/**
 * @aog/core — framework-agnostic domain layer.
 *
 * Phase 1: the fulfillment layer is real. Exports the domain types, the
 * FulfillmentProvider seam, concrete providers, the routing logic, and the
 * provider-agnostic dispatch/custody state machine.
 *
 * Phase 3: the autonomous EV and drone providers go operational behind the same
 * seam — telemetry-driven custody and per-jurisdiction regulatory gating
 * (see ./fulfillment/regulatory.ts).
 *
 * Phase 4: generalize beyond AOG — predictive stocking / reorder points and
 * inter-base transfers (./inventory) to *prevent* groundings, plus spend, SLA
 * and cost-per-delivery analytics (./analytics) for all-company logistics.
 */

export * from "./domain/types.ts";
export * from "./fulfillment/provider.ts";
export * from "./fulfillment/dispatch.ts";
export * from "./fulfillment/router.ts";
export * from "./fulfillment/registry.ts";
export * from "./fulfillment/regulatory.ts";

// Sourcing layer (Phase 2): supplier/marketplace connectors + quote scoring.
export * from "./sourcing/types.ts";
export * from "./sourcing/connector.ts";
export * from "./sourcing/pricing.ts";
export * from "./sourcing/scoring.ts";
export * from "./sourcing/registry.ts";
export { IlsNetworkConnector } from "./sourcing/connectors/ils-network.ts";
export { PartsBaseConnector } from "./sourcing/connectors/partsbase.ts";

export { ManualCourierProvider } from "./fulfillment/providers/manual-courier.ts";
export { HotShotProvider } from "./fulfillment/providers/hot-shot.ts";
export { DedicatedFlightProvider } from "./fulfillment/providers/dedicated-flight.ts";
export { AutonomousEVProvider } from "./fulfillment/providers/autonomous-ev.ts";
export { DroneProvider } from "./fulfillment/providers/drone.ts";

// Inventory & predictive stocking (Phase 4): reorder points + inter-base transfers.
export * from "./inventory/types.ts";
export * from "./inventory/reorder.ts";
export * from "./inventory/transfer.ts";

// Analytics (Phase 4): spend, SLA, cost-per-delivery by provider.
export * from "./analytics/types.ts";
export * from "./analytics/spend.ts";
export * from "./analytics/performance.ts";

// Effectivity (Phase 5): does THIS part number apply to THIS airframe, given its
// model / MSN / embodied service bulletins? The IPC's central question.
export * from "./effectivity/types.ts";
export * from "./effectivity/resolve.ts";

// ERP system-of-record mirror (Phase 4): outbound, idempotent, hash-based sync
// to an adopted ERP via the ErpConnector seam (ERPNext is the reference),
// plus inbound reconciliation (detection only) via the optional ErpReader seam.
export * from "./erp/types.ts";
export * from "./erp/connector.ts";
export * from "./erp/sync.ts";
export * from "./erp/reconcile.ts";
export {
  ERPNextConnector,
  erpConnectorFromEnv,
  toErpNextPayload,
  type ERPNextConfig,
} from "./erp/connectors/erpnext.ts";

export { haversineKm } from "./util/geo.ts";
export { invNormalCdf, zForServiceLevel } from "./util/stats.ts";

// A reference scenario (illustrative sample data) shared by the runnable demo
// and the web Phase-4 dashboards, so both narrate the same numbers.
export { SAMPLE_NETWORK, SAMPLE_BASES, SAMPLE_PARTS, type SampleBase } from "./examples/network.ts";
