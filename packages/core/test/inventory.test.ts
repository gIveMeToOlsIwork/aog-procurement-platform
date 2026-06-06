/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for Phase 4 inventory planning — reorder points (predictive
 * stocking) and inter-base transfers. No IO, no clock.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { GeoPoint } from "../src/domain/types.ts";
import { invNormalCdf, zForServiceLevel } from "../src/util/stats.ts";
import { planReorder, planReorders } from "../src/inventory/reorder.ts";
import { recommendTransfers } from "../src/inventory/transfer.ts";
import type { DemandProfile, ReplenishmentParams, StockPosition } from "../src/inventory/types.ts";

// ── Service-level → z (the safety-stock math) ────────────────────────────────

test("invNormalCdf matches known standard-normal quantiles", () => {
  assert.ok(Math.abs(invNormalCdf(0.5) - 0) < 1e-6);
  assert.ok(Math.abs(invNormalCdf(0.975) - 1.959964) < 1e-4);
  assert.ok(Math.abs(zForServiceLevel(0.95) - 1.644854) < 1e-4);
});

test("invNormalCdf rejects degenerate probabilities", () => {
  assert.throws(() => invNormalCdf(0), RangeError);
  assert.throws(() => invNormalCdf(1), RangeError);
});

// ── Reorder-point planning ───────────────────────────────────────────────────

const DEMAND: DemandProfile = { partNumber: "P1", baseId: "A", meanPerDay: 2, stdDevPerDay: 1 };
const PARAMS: ReplenishmentParams = { partNumber: "P1", leadTimeDays: 4, serviceLevel: 0.95 };

test("planReorder computes reorder point = lead-time demand + safety stock", () => {
  const pos: StockPosition = { partNumber: "P1", baseId: "A", onHand: 10 };
  const s = planReorder(pos, DEMAND, PARAMS);

  // lead-time demand 2*4=8; safety = 1.645*1*sqrt(4)=3.29 → ceil 4; ROP=ceil(11.29)=12.
  assert.equal(s.leadTimeDemand, 8);
  assert.equal(s.safetyStock, 4);
  assert.equal(s.reorderPoint, 12);
  // No costs → batch = ceil(lead-time demand) = 8 → order-up-to 20.
  assert.equal(s.orderUpTo, 20);
  // Position 10 ≤ 12 → triggered; lift back to 20.
  assert.equal(s.reorder, true);
  assert.equal(s.suggestedOrderQty, 10);
});

test("planReorder does not trigger when position is above the reorder point", () => {
  const pos: StockPosition = { partNumber: "P1", baseId: "A", onHand: 11, onOrder: 5 };
  const s = planReorder(pos, DEMAND, PARAMS);
  assert.equal(s.position, 16);
  assert.equal(s.reorder, false);
  assert.equal(s.suggestedOrderQty, 0);
});

test("planReorder uses EOQ for the batch when order/holding costs are supplied", () => {
  const withCosts: ReplenishmentParams = { ...PARAMS, orderCost: 45, holdingCostPerYear: 10 };
  const pos: StockPosition = { partNumber: "P1", baseId: "A", onHand: 0 };
  const s = planReorder(pos, DEMAND, withCosts);
  const eoq = Math.sqrt((2 * (DEMAND.meanPerDay * 365) * 45) / 10);
  assert.equal(s.orderUpTo - s.reorderPoint, Math.ceil(eoq));
});

test("planReorders joins by (part,base), skips unprofiled positions, urgent first", () => {
  const positions: StockPosition[] = [
    { partNumber: "P1", baseId: "A", onHand: 10 }, // triggered (ROP 12)
    { partNumber: "P1", baseId: "B", onHand: 50 }, // not triggered
    { partNumber: "P2", baseId: "A", onHand: 0 }, // no demand/params → skipped
  ];
  const demand: DemandProfile[] = [
    { partNumber: "P1", baseId: "A", meanPerDay: 2, stdDevPerDay: 1 },
    { partNumber: "P1", baseId: "B", meanPerDay: 2, stdDevPerDay: 1 },
  ];
  const out = planReorders(positions, demand, [PARAMS]);
  assert.equal(out.length, 2); // P2 dropped
  assert.equal(out[0].baseId, "A"); // triggered first
  assert.equal(out[0].reorder, true);
  assert.equal(out[1].reorder, false);
});

// ── Inter-base transfers ─────────────────────────────────────────────────────

const LOCATIONS = new Map<string, GeoPoint>([
  ["A", { lat: 47.6, lng: -117.4 }], // deficit base
  ["B", { lat: 47.6, lng: -117.0 }], // ~30 km from A — nearer surplus
  ["C", { lat: 47.6, lng: -116.0 }], // ~105 km from A — farther surplus
]);

function suggestionsForTransferScenario() {
  // Same demand/params at every base → ROP 12, order-up-to 20.
  const demand: DemandProfile[] = ["A", "B", "C"].map((baseId) => ({
    partNumber: "P1",
    baseId,
    meanPerDay: 2,
    stdDevPerDay: 1,
  }));
  const positions: StockPosition[] = [
    { partNumber: "P1", baseId: "A", onHand: 2 }, // deep deficit → needs 18
    { partNumber: "P1", baseId: "B", onHand: 30 }, // movable surplus 10
    { partNumber: "P1", baseId: "C", onHand: 25 }, // movable surplus 5
  ];
  return planReorders(positions, demand, [PARAMS]);
}

test("recommendTransfers pulls from the nearest surplus base first", () => {
  const transfers = recommendTransfers(suggestionsForTransferScenario(), LOCATIONS);
  assert.equal(transfers.length, 2);
  // A needs 18: take 10 from nearest (B), then 5 from farther (C); residual 3 is bought.
  assert.deepEqual(
    transfers.map((t) => [t.fromBaseId, t.toBaseId, t.quantity]),
    [["B", "A", 10], ["C", "A", 5]],
  );
  assert.ok(transfers[0].distanceKm < transfers[1].distanceKm);
});

test("recommendTransfers never robs a base below its own order-up-to level", () => {
  // B is exactly at order-up-to (20): zero movable surplus, so no transfer offered.
  const demand: DemandProfile[] = ["A", "B"].map((baseId) => ({
    partNumber: "P1",
    baseId,
    meanPerDay: 2,
    stdDevPerDay: 1,
  }));
  const positions: StockPosition[] = [
    { partNumber: "P1", baseId: "A", onHand: 2 },
    { partNumber: "P1", baseId: "B", onHand: 20 }, // at S, nothing freely movable
  ];
  const transfers = recommendTransfers(planReorders(positions, demand, [PARAMS]), LOCATIONS);
  assert.equal(transfers.length, 0);
});

test("recommendTransfers skips surplus bases with no known location", () => {
  const transfers = recommendTransfers(
    suggestionsForTransferScenario(),
    new Map([["A", { lat: 47.6, lng: -117.4 }]]), // only the deficit base is located
  );
  assert.equal(transfers.length, 0);
});
