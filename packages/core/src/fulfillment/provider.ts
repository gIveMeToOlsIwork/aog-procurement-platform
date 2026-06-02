/**
 * The extensibility seam (see docs/ARCHITECTURE.md §6).
 *
 * A grounded aircraft does not care *how* a part arrives. Every delivery
 * method — courier today, autonomous EV/drone tomorrow — implements this one
 * interface. Adding autonomy becomes "a new class implementing an existing
 * interface", not a rewrite.
 *
 * STATUS: interface + types only. Provider implementations are stubs.
 */

import type { GeoPoint, PartShipmentSpec, ProviderKind } from "../domain/types.js";

/** "Can you get this part there, how fast, how much?" */
export interface DispatchRequest {
  origin: GeoPoint;
  destination: GeoPoint;
  /** Hard deadline the AOG SLA imposes. */
  neededBy: Date;
  part: PartShipmentSpec;
}

export interface DispatchQuote {
  providerId: string;
  kind: ProviderKind;
  /** False if this provider cannot serve the request (range/payload/regulatory). */
  feasible: boolean;
  estimatedArrival?: Date;
  costEstimate?: number;
  /** Why infeasible, when feasible === false (e.g. "payload exceeds drone limit"). */
  reason?: string;
}

/** A committed order to move the part. */
export interface DispatchOrder extends DispatchRequest {
  dispatchJobId: string;
}

/** Opaque handle returned by a provider after dispatch; used to track/cancel. */
export interface DispatchHandle {
  providerId: string;
  externalRef: string;
}

export type DispatchState =
  | "dispatched"
  | "in_transit"
  | "delivered"
  | "failed"
  | "cancelled";

export interface DispatchStatus {
  state: DispatchState;
  location?: GeoPoint;
  /**
   * Ordered chain-of-custody handoffs/telemetry. First-class because an
   * unattended autonomous vehicle has no human courier to vouch for the part.
   */
  custody: CustodyEvent[];
}

export interface CustodyEvent {
  at: Date;
  holder: string; // person, facility, or vehicle id
  note?: string;
}

/**
 * Implemented by every delivery method. The logistics router quotes all
 * eligible providers and selects the best within SLA + custody constraints.
 */
export interface FulfillmentProvider {
  readonly id: string;
  readonly kind: ProviderKind;

  quote(request: DispatchRequest): Promise<DispatchQuote>;
  dispatch(order: DispatchOrder): Promise<DispatchHandle>;
  track(handle: DispatchHandle): Promise<DispatchStatus>;
  cancel(handle: DispatchHandle): Promise<void>;
}
