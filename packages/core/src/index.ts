/**
 * @aog/core — framework-agnostic domain layer.
 *
 * STATUS: scaffold. Exports the shared domain types and the FulfillmentProvider
 * extensibility seam. Procurement/AOG business logic arrives in Phase 0–1
 * (see docs/ROADMAP.md).
 */

export * from "./domain/types.js";
export * from "./fulfillment/provider.js";
export { ManualCourierProvider } from "./fulfillment/providers/manual-courier.js";
export { AutonomousEVProvider } from "./fulfillment/providers/autonomous-ev.js";
