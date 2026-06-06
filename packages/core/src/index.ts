/**
 * @aog/core — framework-agnostic domain layer.
 *
 * Phase 1: the fulfillment layer is real. Exports the domain types, the
 * FulfillmentProvider seam, concrete providers, the routing logic, and the
 * provider-agnostic dispatch/custody state machine.
 */

export * from "./domain/types.ts";
export * from "./fulfillment/provider.ts";
export * from "./fulfillment/dispatch.ts";
export * from "./fulfillment/router.ts";
export * from "./fulfillment/registry.ts";

export { ManualCourierProvider } from "./fulfillment/providers/manual-courier.ts";
export { HotShotProvider } from "./fulfillment/providers/hot-shot.ts";
export { DedicatedFlightProvider } from "./fulfillment/providers/dedicated-flight.ts";
export { AutonomousEVProvider } from "./fulfillment/providers/autonomous-ev.ts";
export { DroneProvider } from "./fulfillment/providers/drone.ts";

export { haversineKm } from "./util/geo.ts";
