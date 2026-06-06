/**
 * Shared simulation helpers for the "operational today" providers (courier,
 * hot-shot, charter). Real providers would call a carrier API here; these
 * compute a deterministic quote from distance + tunable parameters so the
 * router has something meaningful to choose between.
 */

import type {
  DispatchHandle,
  DispatchOrder,
  DispatchQuote,
  DispatchRequest,
  DispatchStatus,
} from "../provider.ts";
import type { ProviderKind } from "../../domain/types.ts";
import { haversineKm } from "../../util/geo.ts";

export interface GroundParams {
  id: string;
  kind: ProviderKind;
  /** Average speed in km/h. */
  speedKmh: number;
  /** Fixed mobilisation/handling time before movement, in hours. */
  baseHours: number;
  costBase: number;
  costPerKm: number;
}

export function groundQuote(p: GroundParams, request: DispatchRequest): DispatchQuote {
  const km = haversineKm(request.origin, request.destination);
  const hours = p.baseHours + km / p.speedKmh;
  const estimatedArrival = new Date(Date.now() + hours * 3_600_000);
  return {
    providerId: p.id,
    kind: p.kind,
    feasible: true,
    estimatedArrival,
    costEstimate: Math.round(p.costBase + p.costPerKm * km),
  };
}

export function groundDispatch(p: GroundParams, order: DispatchOrder): DispatchHandle {
  const km = haversineKm(order.origin, order.destination);
  const hours = p.baseHours + km / p.speedKmh;
  const dispatchedAt = new Date();
  return {
    providerId: p.id,
    externalRef: `${p.kind.toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    dispatchedAt,
    etaAt: new Date(dispatchedAt.getTime() + hours * 3_600_000),
  };
}

/** Time-based status, for real-clock tracking (the app uses manual stepping for demos). */
export function groundTrack(handle: DispatchHandle): DispatchStatus {
  const now = Date.now();
  if (now >= handle.etaAt.getTime()) {
    return { state: "delivered", custody: [] };
  }
  if (now >= handle.dispatchedAt.getTime()) {
    return { state: "in_transit", custody: [] };
  }
  return { state: "dispatched", custody: [] };
}
