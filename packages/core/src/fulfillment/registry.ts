/**
 * The set of providers the router considers. Adding a provider here — and
 * nothing else — makes it a routing candidate everywhere.
 */

import type { FulfillmentProvider } from "./provider.ts";
import type { ProviderKind } from "../domain/types.ts";
import { ManualCourierProvider } from "./providers/manual-courier.ts";
import { HotShotProvider } from "./providers/hot-shot.ts";
import { DedicatedFlightProvider } from "./providers/dedicated-flight.ts";
import { AutonomousEVProvider } from "./providers/autonomous-ev.ts";
import { DroneProvider } from "./providers/drone.ts";

export const DEFAULT_PROVIDERS: readonly FulfillmentProvider[] = [
  new ManualCourierProvider(),
  new HotShotProvider(),
  new DedicatedFlightProvider(),
  new AutonomousEVProvider(),
  new DroneProvider(),
];

export function getProvider(kind: ProviderKind): FulfillmentProvider | undefined {
  return DEFAULT_PROVIDERS.find((p) => p.kind === kind);
}
