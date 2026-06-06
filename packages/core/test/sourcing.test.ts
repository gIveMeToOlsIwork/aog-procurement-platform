/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for the Phase 2 sourcing layer — no IO, no Prisma.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_SUPPLIER_CONNECTORS } from "../src/sourcing/registry.ts";
import { gatherQuotes } from "../src/sourcing/connector.ts";
import { rankQuotes } from "../src/sourcing/scoring.ts";
import { makeOffer } from "../src/sourcing/pricing.ts";
import type { SourcingRequest } from "../src/sourcing/types.ts";

const REQ: SourcingRequest = {
  partNumber: "H135-HYD-PUMP-01",
  quantity: 1,
  neededBy: new Date(Date.now() + 24 * 3_600_000),
};

test("gatherQuotes fans out to every connector and returns normalised quotes", async () => {
  const quotes = await gatherQuotes(DEFAULT_SUPPLIER_CONNECTORS, REQ);
  assert.ok(quotes.length >= DEFAULT_SUPPLIER_CONNECTORS.length, "expected at least one quote per connector");
  for (const q of quotes) {
    assert.ok(q.unitPrice > 0);
    assert.ok(q.leadTimeHours > 0);
    assert.ok(q.reliability >= 0 && q.reliability <= 1);
    assert.ok(["internal", "ils_network", "partsbase"].includes(q.source));
  }
});

test("marketplace quotes are deterministic for a given part number", async () => {
  const a = await gatherQuotes(DEFAULT_SUPPLIER_CONNECTORS, REQ);
  const b = await gatherQuotes(DEFAULT_SUPPLIER_CONNECTORS, REQ);
  assert.deepEqual(a, b);
});

test("rankQuotes prefers cheaper + faster + more reliable", () => {
  const ranked = rankQuotes([
    { unitPrice: 5000, leadTimeHours: 40, reliability: 0.7, condition: "NEW" }, // worst
    { unitPrice: 3000, leadTimeHours: 8, reliability: 0.95, condition: "NEW" }, // best
    { unitPrice: 4000, leadTimeHours: 20, reliability: 0.8, condition: "SV" },
  ]);
  assert.equal(ranked[0].quote.unitPrice, 3000);
  assert.equal(ranked[ranked.length - 1].quote.unitPrice, 5000);
  // scores are normalised into [0,1]
  assert.ok(ranked[0].score >= ranked[1].score);
});

test("makeOffer encodes condition + cert by supplier kind", () => {
  assert.equal(makeOffer("OEM", 0.9, 24).condition, "NEW");
  assert.equal(makeOffer("OEM", 0.9, 24).certOffered, "FAA_8130_3");
  assert.equal(makeOffer("BROKER", 0.8, 6).condition, "SV");
  assert.equal(makeOffer("BROKER", 0.8, 6).certOffered, "EASA_FORM_1");
});
