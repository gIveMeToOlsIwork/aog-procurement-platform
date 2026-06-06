/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for the Phase 1 fulfillment logic — no IO, no Prisma.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_PROVIDERS } from "../src/fulfillment/registry.ts";
import { route, selectBest } from "../src/fulfillment/router.ts";
import { advanceDispatch, nextDispatchState, startDispatch } from "../src/fulfillment/dispatch.ts";
import type { DispatchRequest } from "../src/fulfillment/provider.ts";

const SEA = { lat: 47.45, lng: -122.31 };
const HUB = { lat: 47.6, lng: -117.4 };
const NEAR = { lat: 47.6, lng: -116.9 }; // ~37 km from HUB — within EV + drone range

function req(destination = SEA, weightKg?: number): DispatchRequest {
  return {
    origin: HUB,
    destination,
    neededBy: new Date(Date.now() + 24 * 3_600_000),
    part: { partNumber: "X", quantity: 1, condition: "NEW", weightKg },
  };
}

test("router returns a quote per provider and picks a feasible one", async () => {
  const { quotes, best } = await route(DEFAULT_PROVIDERS, req());
  assert.equal(quotes.length, DEFAULT_PROVIDERS.length);
  assert.ok(best, "expected a winning quote");
  assert.equal(best!.feasible, true);
});

test("autonomous/drone providers are gated (not feasible) in Phase 1", async () => {
  // NEAR is within range/payload, so infeasibility is the Phase 3 gate, not physics.
  const { quotes } = await route(DEFAULT_PROVIDERS, req(NEAR));
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const drone = quotes.find((q) => q.kind === "drone");
  assert.equal(ev?.feasible, false);
  assert.equal(drone?.feasible, false);
  assert.match(ev?.reason ?? "", /Phase 3/);
});

test("selectBest prefers the soonest ETA", () => {
  const soon = new Date(Date.now() + 1000);
  const later = new Date(Date.now() + 100000);
  const best = selectBest([
    { providerId: "a", kind: "manual_courier", feasible: true, estimatedArrival: later, costEstimate: 1 },
    { providerId: "b", kind: "hot_shot", feasible: true, estimatedArrival: soon, costEstimate: 999 },
  ]);
  assert.equal(best?.providerId, "b");
});

test("dispatch state machine advances and is terminal at delivered", () => {
  assert.equal(nextDispatchState("dispatched"), "in_transit");
  assert.equal(nextDispatchState("in_transit"), "delivered");
  assert.equal(nextDispatchState("delivered"), null);
});

test("custody grows by one event per advance; unattended holder is a vehicle", () => {
  let snap = startDispatch("autonomous_ev", "AEV-7");
  assert.equal(snap.state, "dispatched");
  assert.equal(snap.custody.length, 1);
  assert.match(snap.custody[0].holder, /Autonomous EV AEV-7/);

  snap = advanceDispatch(snap, "autonomous_ev", "AEV-7");
  assert.equal(snap.state, "in_transit");
  assert.equal(snap.custody.length, 2);

  snap = advanceDispatch(snap, "autonomous_ev", "AEV-7");
  assert.equal(snap.state, "delivered");
  assert.equal(snap.custody.length, 3);

  const terminal = advanceDispatch(snap, "autonomous_ev", "AEV-7");
  assert.equal(terminal.state, "delivered"); // unchanged
});
