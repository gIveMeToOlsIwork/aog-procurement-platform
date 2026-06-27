/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for the fulfillment logic — no IO, no Prisma.
 * Covers Phase 1 (router + dispatch/custody state machine) and Phase 3
 * (autonomous EV/drone: regulatory gating + telemetry-driven custody).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_PROVIDERS } from "../src/fulfillment/registry.ts";
import { route, selectBest } from "../src/fulfillment/router.ts";
import { advanceDispatch, nextDispatchState, startDispatch } from "../src/fulfillment/dispatch.ts";
import type { DispatchOrder, DispatchRequest } from "../src/fulfillment/provider.ts";
import {
  DEFAULT_APPROVED_REGIONS,
  isAuthorised,
  regionFor,
} from "../src/fulfillment/regulatory.ts";
import { AutonomyFleet, type AutonomyParams } from "../src/fulfillment/providers/_autonomy.ts";
import { AutonomousEVProvider } from "../src/fulfillment/providers/autonomous-ev.ts";

const HUB = { lat: 47.6, lng: -117.4 };
const SEA = { lat: 47.45, lng: -122.31 }; // ~370 km from HUB — beyond EV + drone range
const NEAR = { lat: 47.6, lng: -116.9 }; // ~37 km from HUB — within EV + drone range, approved
const OUTSIDE = { lat: 47.6, lng: -115.9 }; // ~113 km, within range but outside any approved region

// Default to a light, KNOWN weight so tests that aren't about weight clear the
// autonomy payload gate (autonomy now fails closed on unknown weight); the
// weight/hazmat tests override part.weightKg / part.hazmat explicitly.
function req(destination = SEA, weightKg: number | undefined = 2): DispatchRequest {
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

// ── Phase 3: autonomy as just-another-provider ───────────────────────────────

test("autonomous EV + drone are operational (feasible) within an approved jurisdiction", async () => {
  // NEAR is within range/payload and in a road-autonomy + BVLOS approved region.
  const { quotes } = await route(DEFAULT_PROVIDERS, req(NEAR));
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const drone = quotes.find((q) => q.kind === "drone");
  assert.equal(ev?.feasible, true);
  assert.equal(drone?.feasible, true);
  assert.ok((ev?.costEstimate ?? 0) > 0, "feasible quote carries a cost");
  assert.ok(ev?.estimatedArrival, "feasible quote carries an ETA");
});

test("autonomy is regulatory-gated outside an approved jurisdiction", async () => {
  // OUTSIDE is within range but in no approved region — the gate is law, not physics.
  const { quotes } = await route(DEFAULT_PROVIDERS, req(OUTSIDE));
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const drone = quotes.find((q) => q.kind === "drone");
  assert.equal(ev?.feasible, false);
  assert.equal(drone?.feasible, false);
  assert.match(ev?.reason ?? "", /jurisdiction/);
  assert.match(drone?.reason ?? "", /jurisdiction/);
});

test("autonomy is range-gated on long hauls", async () => {
  const { quotes } = await route(DEFAULT_PROVIDERS, req(SEA));
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const drone = quotes.find((q) => q.kind === "drone");
  assert.equal(ev?.feasible, false);
  assert.match(ev?.reason ?? "", /range/);
  assert.equal(drone?.feasible, false);
  assert.match(drone?.reason ?? "", /range/);
});

test("drone rejects an over-payload part while the EV still carries it", async () => {
  const { quotes } = await route(DEFAULT_PROVIDERS, req(NEAR, 10)); // 10 kg > drone's 5 kg
  const drone = quotes.find((q) => q.kind === "drone");
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  assert.equal(drone?.feasible, false);
  assert.match(drone?.reason ?? "", /payload/);
  assert.equal(ev?.feasible, true);
});

test("dangerous goods bar the autonomous modes; human-attended ground still serves", async () => {
  const r = req(NEAR);
  const dg = { ...r, part: { ...r.part, hazmat: true } };
  const { quotes } = await route(DEFAULT_PROVIDERS, dg);
  const drone = quotes.find((q) => q.kind === "drone");
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const courier = quotes.find((q) => q.kind === "manual_courier");
  const charter = quotes.find((q) => q.kind === "dedicated_flight");
  assert.equal(drone?.feasible, false);
  assert.equal(ev?.feasible, false);
  assert.match(ev?.reason ?? "", /[Dd]angerous goods/);
  assert.equal(courier?.feasible, true, "a human-attended ground courier still carries DG");
  assert.equal(charter?.feasible, true, "a cargo charter still carries DG");
});

test("autonomy fails CLOSED on unknown weight — never assumes a part is light", async () => {
  const r = req(NEAR);
  const unweighed = { ...r, part: { ...r.part, weightKg: undefined } };
  const { quotes } = await route(DEFAULT_PROVIDERS, unweighed);
  const ev = quotes.find((q) => q.kind === "autonomous_ev");
  const drone = quotes.find((q) => q.kind === "drone");
  assert.equal(ev?.feasible, false);
  assert.equal(drone?.feasible, false);
  assert.match(ev?.reason ?? "", /[Ww]eight unknown/);
});

test("constructor-injected regions gate routes: no approvals → nothing flies", async () => {
  const grounded = new AutonomousEVProvider([]);
  const q = await grounded.quote(req(NEAR));
  assert.equal(q.feasible, false);
  assert.match(q.reason ?? "", /jurisdiction/);
});

test("regulatory helpers resolve jurisdiction and authorisation", () => {
  assert.equal(regionFor(HUB, DEFAULT_APPROVED_REGIONS)?.name, "US-PNW");
  assert.equal(regionFor(OUTSIDE, DEFAULT_APPROVED_REGIONS), undefined);
  assert.equal(isAuthorised("road_autonomy", [HUB, NEAR], DEFAULT_APPROVED_REGIONS), true);
  assert.equal(isAuthorised("bvlos", [HUB, OUTSIDE], DEFAULT_APPROVED_REGIONS), false);
});

// ── Phase 3: telemetry-driven tracking + custody (no human courier) ───────────

const FLEET_PARAMS: AutonomyParams = {
  id: "autonomous-ev",
  kind: "autonomous_ev",
  rangeKm: 300,
  payloadKg: 50,
  speedKmh: 80,
  costBase: 40,
  costPerKm: 0.4,
  authorisation: "road_autonomy",
  authorisationLabel: "road-autonomy approval",
};

function order(destination = NEAR): DispatchOrder {
  return { ...req(destination), dispatchJobId: "J1" };
}

test("telemetry track walks dispatched → in_transit → delivered with vehicle custody", () => {
  const fleet = new AutonomyFleet(FLEET_PARAMS);
  const t0 = new Date("2026-06-06T00:00:00Z");
  const handle = fleet.dispatch(order(), t0);

  // At dispatch: secured by the vehicle, not a person.
  const atStart = fleet.track(handle, t0);
  assert.equal(atStart.state, "dispatched");
  assert.equal(atStart.custody.length, 1);
  assert.match(atStart.custody[0].holder, /Autonomous EV/);

  // Midway: in transit with an interpolated GPS fix between origin and destination.
  const mid = new Date((t0.getTime() + handle.etaAt.getTime()) / 2);
  const enRoute = fleet.track(handle, mid);
  assert.equal(enRoute.state, "in_transit");
  assert.ok(enRoute.location, "telemetry reports a position");
  assert.ok(enRoute.location!.lng > HUB.lng && enRoute.location!.lng < NEAR.lng);
  assert.ok(enRoute.custody.length >= 2);

  // After ETA: delivered, with custody handed to base receiving.
  const after = new Date(handle.etaAt.getTime() + 1000);
  const done = fleet.track(handle, after);
  assert.equal(done.state, "delivered");
  assert.equal(done.custody.at(-1)?.holder, "Base receiving");
});

test("cancel aborts the mission and track reports cancelled thereafter", () => {
  const fleet = new AutonomyFleet(FLEET_PARAMS);
  const t0 = new Date("2026-06-06T00:00:00Z");
  const handle = fleet.dispatch(order(), t0);

  const mid = new Date((t0.getTime() + handle.etaAt.getTime()) / 2);
  fleet.cancel(handle, mid);

  const after = new Date(handle.etaAt.getTime() + 1000);
  const status = fleet.track(handle, after); // even past ETA, a cancelled mission stays cancelled
  assert.equal(status.state, "cancelled");
  assert.match(status.custody.at(-1)?.note ?? "", /aborted/);
});
