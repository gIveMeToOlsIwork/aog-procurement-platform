/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for Phase 4 analytics — spend rollups, SLA, and
 * cost-per-delivery by provider. No IO.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { summariseSpend } from "../src/analytics/spend.ts";
import { summariseSla, costPerProvider } from "../src/analytics/performance.ts";
import type { DeliveryRecord, SpendRecord } from "../src/analytics/types.ts";

// ── Spend analytics ──────────────────────────────────────────────────────────

const SPEND: SpendRecord[] = [
  { supplierName: "OEM-A", baseId: "B1", category: "avionics", priority: "AOG", amount: 1000 },
  { supplierName: "OEM-A", baseId: "B1", category: "avionics", priority: "ROUTINE", amount: 200 },
  { supplierName: "Dist-B", baseId: "B2", category: "hydraulics", priority: "CRITICAL", amount: 500 },
];

test("summariseSpend rolls up by supplier, base, category and priority", () => {
  const s = summariseSpend(SPEND);
  assert.equal(s.totalSpend, 1700);
  assert.equal(s.orderCount, 3);
  assert.deepEqual(s.bySupplier, { "OEM-A": 1200, "Dist-B": 500 });
  assert.deepEqual(s.byBase, { B1: 1200, B2: 500 });
  assert.deepEqual(s.byCategory, { avionics: 1200, hydraulics: 500 });
  assert.deepEqual(s.byPriority, { AOG: 1000, CRITICAL: 500, ROUTINE: 200 });
  assert.equal(s.aogSpendShare, 0.59); // 1000/1700 — the premium predictive stocking attacks
});

test("summariseSpend handles an empty set without dividing by zero", () => {
  const s = summariseSpend([]);
  assert.equal(s.totalSpend, 0);
  assert.equal(s.aogSpendShare, 0);
  assert.deepEqual(s.byPriority, { AOG: 0, CRITICAL: 0, ROUTINE: 0 });
});

// ── SLA & fleet performance ──────────────────────────────────────────────────

const T0 = new Date("2026-06-06T00:00:00Z");
const hrs = (n: number) => new Date(T0.getTime() + n * 3_600_000);

const DELIVERIES: DeliveryRecord[] = [
  // On time: delivered 8h after declared, promised 10h.
  { provider: "drone", baseId: "B1", priority: "AOG", cost: 50, declaredAt: T0, promisedBy: hrs(10), deliveredAt: hrs(8) },
  // Late: delivered 9h after declared, promised 5h.
  { provider: "drone", baseId: "B1", priority: "AOG", cost: 70, declaredAt: T0, promisedBy: hrs(5), deliveredAt: hrs(9) },
  // On time, pricier human leg.
  { provider: "manual_courier", baseId: "B2", priority: "ROUTINE", cost: 300, declaredAt: T0, promisedBy: hrs(12), deliveredAt: hrs(6) },
  // Still in flight — counted, but excluded from timing stats.
  { provider: "manual_courier", baseId: "B2", priority: "CRITICAL", cost: 280, declaredAt: T0, promisedBy: hrs(4) },
];

test("summariseSla measures on-time rate and resolution over delivered legs only", () => {
  const s = summariseSla(DELIVERIES);
  assert.equal(s.total, 4);
  assert.equal(s.delivered, 3); // the in-flight leg is excluded from timing
  assert.equal(s.breaches, 1);
  assert.equal(s.onTimeRate, 0.67); // 2 of 3 delivered on time
  assert.equal(s.avgResolutionHours, 7.67); // (8 + 9 + 6) / 3
});

test("costPerProvider ranks providers cheapest-per-leg first (autonomy crossover)", () => {
  const rows = costPerProvider(DELIVERIES);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].provider, "drone"); // 120 / 2 = 60 avg, beats courier
  assert.equal(rows[0].avgCostPerDelivery, 60);
  assert.equal(rows[0].onTimeRate, 0.5); // 1 of 2 drone legs on time

  assert.equal(rows[1].provider, "manual_courier");
  assert.equal(rows[1].deliveries, 2);
  assert.equal(rows[1].totalCost, 580);
  assert.equal(rows[1].avgCostPerDelivery, 290); // 580 / 2 legs (incl. in-flight)
  assert.equal(rows[1].onTimeRate, 1); // its one delivered leg was on time
});
