/**
 * Provider-agnostic dispatch lifecycle + chain-of-custody.
 *
 * The valid state transitions and what each handoff means are *domain* rules,
 * so they live here — independent of any provider or persistence layer. A
 * caller (e.g. the web app) persists snapshots; it does not re-encode the rules.
 */

import type { CustodyEvent, DispatchState } from "./provider.ts";
import type { ProviderKind } from "../domain/types.ts";

/** Forward progression of a healthy shipment. `failed`/`cancelled` are terminal. */
export const DISPATCH_FLOW: DispatchState[] = ["quoted", "dispatched", "in_transit", "delivered"];

export function isTerminal(state: DispatchState): boolean {
  return state === "delivered" || state === "failed" || state === "cancelled";
}

/** Next state in the happy-path flow, or null if already terminal. */
export function nextDispatchState(state: DispatchState): DispatchState | null {
  const i = DISPATCH_FLOW.indexOf(state);
  if (i < 0 || i >= DISPATCH_FLOW.length - 1) return null;
  return DISPATCH_FLOW[i + 1];
}

/** A point-in-time view of a shipment the caller persists. */
export interface DispatchSnapshot {
  state: DispatchState;
  custody: CustodyEvent[];
}

/**
 * Who is holding the part for a given provider. For unattended providers the
 * holder is a *vehicle id*, not a person — which is exactly why custody is
 * tracked explicitly (no human courier implicitly vouches for the part).
 */
export function custodianFor(kind: ProviderKind, ref: string): string {
  switch (kind) {
    case "manual_courier":
      return `Courier (${ref})`;
    case "hot_shot":
      return `Hot-shot driver (${ref})`;
    case "dedicated_flight":
      return `Charter crew (${ref})`;
    case "autonomous_ev":
      return `Autonomous EV ${ref}`;
    case "drone":
      return `Drone ${ref}`;
  }
}

function noteFor(state: DispatchState): string {
  switch (state) {
    case "dispatched":
      return "Picked up at origin; seal verified";
    case "in_transit":
      return "In transit to destination base";
    case "delivered":
      return "Delivered to base — custody transferred to receiving";
    case "cancelled":
      return "Dispatch cancelled";
    case "failed":
      return "Dispatch failed";
    default:
      return "";
  }
}

/** Begin a dispatch: enters `dispatched` with the first custody handoff. */
export function startDispatch(kind: ProviderKind, ref: string, at: Date = new Date()): DispatchSnapshot {
  return {
    state: "dispatched",
    custody: [{ at, holder: custodianFor(kind, ref), note: noteFor("dispatched") }],
  };
}

/**
 * Advance a shipment one step and append the corresponding custody event.
 * Returns the same snapshot unchanged if already terminal.
 */
export function advanceDispatch(
  snap: DispatchSnapshot,
  kind: ProviderKind,
  ref: string,
  at: Date = new Date(),
): DispatchSnapshot {
  const next = nextDispatchState(snap.state);
  if (!next) return snap;
  const holder = next === "delivered" ? "Base receiving" : custodianFor(kind, ref);
  return {
    state: next,
    custody: [...snap.custody, { at, holder, note: noteFor(next) }],
  };
}
