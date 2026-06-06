/**
 * Phase 4, end to end, as a runnable worked example.
 *
 *   node --experimental-strip-types demo/phase4.ts
 *
 * No install, no network, no database — it constructs one realistic HEMS network
 * and runs the actual Phase-4 core functions (the same ones the unit tests and
 * the web dashboard call), narrating each decision with the numbers it computed.
 * The point is legibility: a reader can follow the reasoning from "a base is
 * short a part" to "transfer, don't buy" to "here is where the money and time
 * actually go" without standing anything up.
 */

import { planReorders } from "../src/inventory/reorder.ts";
import { recommendTransfers } from "../src/inventory/transfer.ts";
import { summariseSpend } from "../src/analytics/spend.ts";
import { summariseSla, costPerProvider } from "../src/analytics/performance.ts";
import { zForServiceLevel } from "../src/util/stats.ts";
import { SAMPLE_NETWORK } from "../src/examples/network.ts";

// The network: a small Pacific-Northwest HEMS operator (one hub, two rural bases).
// Same reference scenario the web dashboards render — see src/examples/network.ts.
const BASES = SAMPLE_NETWORK.bases;
const baseLocations = SAMPLE_NETWORK.baseLocations;
const { positions, demand, params } = SAMPLE_NETWORK;

// ─────────────────────────────────────────────────────────────────────────────
// Reporting helpers (plain text, so the output pastes cleanly into a doc).
// ─────────────────────────────────────────────────────────────────────────────

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const padL = (s: string | number, n: number) => String(s).padStart(n);
const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const rule = (label = "") =>
  console.log("\n" + (label ? `── ${label} ` : "").padEnd(78, "─"));
function bar(share: number, width = 24): string {
  const filled = Math.round(share * width);
  return "█".repeat(filled) + "·".repeat(width - filled);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Predictive stocking — prevent the AOG before an aircraft is ever grounded.
// ─────────────────────────────────────────────────────────────────────────────

console.log("PHASE 4 — GENERALIZE BEYOND AOG  (worked example, computed live)\n");
console.log("A 3-base HEMS network. Phases 0–3 react to a grounded aircraft;");
console.log("Phase 4 asks the cheaper question: what should already be on the shelf,");
console.log("and when one base is short, can another base cover it without a purchase?");

const suggestions = planReorders(positions, demand, params);

rule("Reorder picture (most urgent first)");
console.log(
  pad("part", 10) + pad("base", 8) + padL("on-hand", 9) + padL("ROP", 6) +
    padL("up-to", 7) + padL("order", 7) + "  status",
);
for (const s of suggestions) {
  const status = s.reorder ? "▲ BELOW reorder point" : "ok";
  console.log(
    pad(s.partNumber, 10) + pad(s.baseId, 8) + padL(s.position, 9) + padL(s.reorderPoint, 6) +
      padL(s.orderUpTo, 7) + padL(s.suggestedOrderQty || "—", 7) + "  " + status,
  );
}

// Show the safety-stock math for the at-risk grounding part, so the ROP isn't a black box.
const atRisk = suggestions.find((s) => s.partNumber === "206-040" && s.baseId === "PNW-2")!;
const p = params.find((x) => x.partNumber === "206-040")!;
const d = demand.find((x) => x.partNumber === "206-040" && x.baseId === "PNW-2")!;
const z = zForServiceLevel(p.serviceLevel);
rule("Why ROP = " + atRisk.reorderPoint + " for 206-040 @ PNW-2");
console.log(`  lead-time demand = ${d.meanPerDay}/day × ${p.leadTimeDays} d            = ${atRisk.leadTimeDemand}`);
console.log(`  safety stock     = z(${p.serviceLevel}) × σ ${d.stdDevPerDay} × √${p.leadTimeDays} d  = ${z.toFixed(2)} × ${d.stdDevPerDay} × ${Math.sqrt(p.leadTimeDays).toFixed(2)} → ${atRisk.safetyStock}`);
console.log(`  reorder point    = ceil(${atRisk.leadTimeDemand} + ${atRisk.safetyStock})              = ${atRisk.reorderPoint}`);
console.log(`  on hand ${atRisk.position} ≤ ${atRisk.reorderPoint}: a stockout here is a *future* AOG, so act now.`);

// ─────────────────────────────────────────────────────────────────────────────
// 2. Inter-base transfers — rebalance before buying.
// ─────────────────────────────────────────────────────────────────────────────

const transfers = recommendTransfers(suggestions, baseLocations);

rule("Cheapest fix is not always a purchase");
if (transfers.length === 0) {
  console.log("  No movable surplus anywhere — every shortfall must be bought.");
} else {
  for (const t of transfers) {
    const need = suggestions.find((s) => s.partNumber === t.partNumber && s.baseId === t.toBaseId)!;
    console.log(
      `  ${t.partNumber}: move ${t.quantity}× from ${t.fromBaseId} (${BASES[t.fromBaseId].name}) ` +
        `→ ${t.toBaseId}, ${t.distanceKm} km`,
    );
    const residual = need.suggestedOrderQty - transfers
      .filter((x) => x.partNumber === t.partNumber && x.toBaseId === t.toBaseId)
      .reduce((sum, x) => sum + x.quantity, 0);
    if (residual > 0) {
      console.log(`     residual ${residual}× → routine PO (no aircraft is down: ROUTINE, not AOG)`);
    }
  }
  console.log("  A transfer is just a dispatch leg the Phase 1–3 router already runs.");
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Analytics — where the money and the time actually go.
// ─────────────────────────────────────────────────────────────────────────────
// A quarter of settled purchase lines and completed delivery legs.
const spend = summariseSpend(SAMPLE_NETWORK.spend);

rule("Spend, last quarter — " + money(spend.totalSpend) + " across " + spend.orderCount + " lines");
const priorities: Array<keyof typeof spend.byPriority> = ["AOG", "CRITICAL", "ROUTINE"];
for (const k of priorities) {
  const share = spend.totalSpend ? spend.byPriority[k] / spend.totalSpend : 0;
  console.log(`  ${pad(k, 9)} ${bar(share)} ${padL(pct(share), 4)}  ${money(spend.byPriority[k])}`);
}
console.log(`  AOG-premium share = ${pct(spend.aogSpendShare)} — the exact slice predictive stocking exists to shrink.`);

// Completed legs this quarter, mixed across providers.
const sla = summariseSla(SAMPLE_NETWORK.deliveries);
const fleet = costPerProvider(SAMPLE_NETWORK.deliveries);

rule("SLA — " + pct(sla.onTimeRate) + " on-time, " + sla.avgResolutionHours + " h mean resolution");
console.log(`  ${sla.delivered}/${sla.total} legs delivered · ${sla.breaches} SLA breach(es)`);

rule("Cost per delivered leg, cheapest first (the autonomy-crossover scoreboard)");
console.log("  " + pad("provider", 18) + padL("legs", 5) + padL("avg/leg", 10) + padL("on-time", 9));
for (const row of fleet) {
  console.log(
    "  " + pad(row.provider, 18) + padL(row.deliveries, 5) + padL(money(row.avgCostPerDelivery), 10) +
      padL(pct(row.onTimeRate), 9),
  );
}
console.log("\n  Autonomy now undercuts every human-driven mode per leg — the signal to");
console.log("  shift routine and light-AOG volume onto drones/EVs where they're approved.");
console.log("");
