/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for the Phase 4 ERP sync + reconciliation layer — no IO,
 * no real ERP. The ERPNext connector is exercised with an injected fake
 * fetch; the reconciler with a scripted fake ErpReader.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  hashDoc,
  planSync,
  runSync,
  syncKey,
  type SyncPlanEntry,
} from "../src/erp/sync.ts";
import { diffOwnedFields, reconcile } from "../src/erp/reconcile.ts";
import {
  ERPNextConnector,
  erpConnectorFromEnv,
  toErpNextPayload,
} from "../src/erp/connectors/erpnext.ts";
import { isErpReader, type ErpConnector, type ErpReader } from "../src/erp/connector.ts";
import type {
  ErpDoc,
  ErpDocKind,
  ErpFetchResult,
  ErpItemDoc,
  ErpPurchaseOrderDoc,
  ErpPurchaseReceiptDoc,
  ErpPushResult,
  ErpSupplierDoc,
  ErpSyncState,
} from "../src/erp/types.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SUPPLIER: ErpSupplierDoc = {
  kind: "supplier",
  localId: "sup-1",
  name: "Heli Components OEM",
  supplierKind: "OEM",
};

const ITEM: ErpItemDoc = {
  kind: "item",
  localId: "item-1",
  partNumber: "H135-HYD-PUMP-01",
  description: "Hydraulic pump, H135 main system",
  manufacturer: "Heli Components",
  serialized: true,
};

const PO: ErpPurchaseOrderDoc = {
  kind: "purchase_order",
  localId: "po-1",
  supplierLocalId: "sup-1",
  itemLocalIds: ["item-1"],
  lines: [{ partNumber: "H135-HYD-PUMP-01", quantity: 1, unitPrice: 4200 }],
  totalPrice: 4200,
  raisedAt: "2026-06-01T08:30:00.000Z",
  priority: "AOG",
};

const RECEIPT: ErpPurchaseReceiptDoc = {
  kind: "purchase_receipt",
  localId: "rcpt-1",
  purchaseOrderLocalId: "po-1",
  receivedAt: "2026-06-02T14:00:00.000Z",
  condition: "NEW",
  certType: "FAA_8130_3",
  certRef: "8130-3-XYZ-001",
};

/** In-memory connector that records calls (doc + prior state) and answers from a script. */
function fakeConnector(
  outcome: (doc: ErpDoc) => Omit<ErpPushResult, "localId" | "kind"> = () => ({
    status: "created",
    externalId: "EXT-OK",
  }),
): ErpConnector & { pushed: ErpDoc[]; existings: (ErpSyncState | undefined)[] } {
  const pushed: ErpDoc[] = [];
  const existings: (ErpSyncState | undefined)[] = [];
  return {
    id: "fake",
    pushed,
    existings,
    async ping() {
      return true;
    },
    async push(doc, existing) {
      pushed.push(doc);
      existings.push(existing);
      return { localId: doc.localId, kind: doc.kind, ...outcome(doc) };
    },
  };
}

// ---------------------------------------------------------------------------
// hashDoc
// ---------------------------------------------------------------------------

test("hashDoc is stable across calls and insensitive to key insertion order", () => {
  const reordered = {
    supplierKind: "OEM",
    name: "Heli Components OEM",
    localId: "sup-1",
    kind: "supplier",
  } as ErpSupplierDoc;
  assert.equal(hashDoc(SUPPLIER), hashDoc(SUPPLIER));
  assert.equal(hashDoc(SUPPLIER), hashDoc(reordered));
  assert.match(hashDoc(SUPPLIER), /^[0-9a-f]{8}$/);
});

test("hashDoc changes when content changes — including nested line items", () => {
  assert.notEqual(hashDoc(SUPPLIER), hashDoc({ ...SUPPLIER, name: "Renamed Supplier" }));
  const repriced: ErpPurchaseOrderDoc = {
    ...PO,
    lines: [{ ...PO.lines[0], unitPrice: 4300 }],
  };
  assert.notEqual(hashDoc(PO), hashDoc(repriced));
});

test("hashDoc is sensitive to array order — reordered lines are a content change", () => {
  const lineA = { partNumber: "PN-A", quantity: 1, unitPrice: 100 };
  const lineB = { partNumber: "PN-B", quantity: 2, unitPrice: 50 };
  const ab: ErpPurchaseOrderDoc = { ...PO, lines: [lineA, lineB] };
  const ba: ErpPurchaseOrderDoc = { ...PO, lines: [lineB, lineA] };
  assert.notEqual(hashDoc(ab), hashDoc(ba));
});

test("syncKey is kind:localId", () => {
  assert.equal(syncKey(PO), "purchase_order:po-1");
  assert.equal(syncKey({ kind: "supplier", localId: "sup-1" }), "supplier:sup-1");
});

// ---------------------------------------------------------------------------
// planSync
// ---------------------------------------------------------------------------

test("planSync orders by dependency tier, stable within a tier", () => {
  const item2: ErpItemDoc = { ...ITEM, localId: "item-2", partNumber: "PN-2" };
  // Deliberately scrambled input: receipt first, PO before its supplier.
  const plan = planSync([RECEIPT, PO, ITEM, SUPPLIER, item2], new Map());
  assert.deepEqual(
    plan.map((e) => syncKey(e.doc)),
    [
      "item:item-1", // tier 0, input order preserved
      "supplier:sup-1",
      "item:item-2",
      "purchase_order:po-1", // tier 1
      "purchase_receipt:rcpt-1", // tier 2
    ],
  );
});

test("planSync decides skip/update/create from hash + externalId", () => {
  const state = new Map<string, ErpSyncState>([
    // Same hash, externalId known → nothing to do.
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: hashDoc(SUPPLIER) }],
    // externalId known but content drifted → update in place.
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: "deadbeef" }],
    // Hash recorded but no externalId (e.g. earlier create failed) → create.
    [syncKey(PO), { docHash: hashDoc(PO) }],
  ]);
  const plan = planSync([SUPPLIER, ITEM, PO, RECEIPT], state);
  const byKey = new Map(plan.map((e) => [syncKey(e.doc), e.action]));
  assert.equal(byKey.get("supplier:sup-1"), "skip");
  assert.equal(byKey.get("item:item-1"), "update");
  assert.equal(byKey.get("purchase_order:po-1"), "create");
  assert.equal(byKey.get("purchase_receipt:rcpt-1"), "create"); // never synced
});

// ---------------------------------------------------------------------------
// runSync
// ---------------------------------------------------------------------------

test("runSync skips without calling the connector and echoes the known externalId", async () => {
  const connector = fakeConnector();
  const state = new Map<string, ErpSyncState>([
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: hashDoc(SUPPLIER) }],
  ]);
  const plan: SyncPlanEntry[] = [{ doc: SUPPLIER, action: "skip" }];
  const results = await runSync(connector, plan, state);
  assert.deepEqual(results, [
    { localId: "sup-1", kind: "supplier", status: "skipped", externalId: "SUP-EXT" },
  ]);
  assert.equal(connector.pushed.length, 0, "skip must not touch the connector");
});

test("runSync cascades dependency failure: failed supplier → failed PO → failed receipt", async () => {
  const connector = fakeConnector((doc) =>
    doc.kind === "supplier"
      ? { status: "failed", error: "417 supplier rejected" }
      : { status: "created", externalId: "EXT-OK" },
  );
  const plan = planSync([SUPPLIER, PO, RECEIPT], new Map());
  const results = await runSync(connector, plan, new Map());

  assert.equal(results[0].status, "failed"); // the supplier itself
  assert.deepEqual(results[1], {
    localId: "po-1",
    kind: "purchase_order",
    status: "failed",
    error: "dependency failed: supplier:sup-1",
  });
  assert.deepEqual(results[2], {
    localId: "rcpt-1",
    kind: "purchase_receipt",
    status: "failed",
    error: "dependency failed: purchase_order:po-1",
  });
  // Only the supplier ever reached the connector — dependants were gated.
  assert.deepEqual(connector.pushed.map((d) => d.kind), ["supplier"]);
});

test("runSync accepts dependencies satisfied by prior state", async () => {
  const connector = fakeConnector();
  const state = new Map<string, ErpSyncState>([
    // Supplier and item synced on an earlier run; not part of today's plan.
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: hashDoc(SUPPLIER) }],
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: hashDoc(ITEM) }],
  ]);
  const results = await runSync(connector, [{ doc: PO, action: "create" }], state);
  assert.equal(results[0].status, "created");
  assert.equal(connector.pushed.length, 1);
});

test("runSync gates a PO on its line items, not just its supplier", async () => {
  const connector = fakeConnector((doc) =>
    doc.kind === "item"
      ? { status: "failed", error: "417 item rejected" }
      : { status: "created", externalId: "EXT-OK" },
  );
  const plan = planSync([SUPPLIER, ITEM, PO, RECEIPT], new Map());
  const results = await runSync(connector, plan, new Map());
  const byKey = new Map(results.map((r) => [`${r.kind}:${r.localId}`, r]));

  assert.equal(byKey.get("supplier:sup-1")?.status, "created");
  assert.equal(byKey.get("item:item-1")?.status, "failed");
  assert.deepEqual(byKey.get("purchase_order:po-1"), {
    localId: "po-1",
    kind: "purchase_order",
    status: "failed",
    error: "dependency failed: item:item-1",
  });
  assert.equal(byKey.get("purchase_receipt:rcpt-1")?.status, "failed");
  // The gated PO and receipt never reached the connector.
  assert.deepEqual(connector.pushed.map((d) => d.kind), ["supplier", "item"]);
});

test("runSync does not gate on a failed UPDATE of a dependency that already exists in the ERP", async () => {
  const connector = fakeConnector((doc) =>
    doc.kind === "supplier"
      ? { status: "failed", error: "417 stale content rejected" }
      : { status: "created", externalId: "EXT-OK" },
  );
  // Supplier and item already live in the ERP from a prior run; the supplier's
  // content drifted (update planned) while the PO is new.
  const state = new Map<string, ErpSyncState>([
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: "deadbeef" }],
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: hashDoc(ITEM) }],
  ]);
  const results = await runSync(
    connector,
    [
      { doc: SUPPLIER, action: "update" },
      { doc: PO, action: "create" },
    ],
    state,
  );
  assert.equal(results[0].status, "failed"); // the stale supplier update itself
  // The supplier document still exists ERP-side, so the PO's link validates.
  assert.equal(results[1].status, "created");
});

test("runSync never dependency-gates a skip — its content is already in the ERP", async () => {
  const connector = fakeConnector(() => ({ status: "failed", error: "417 rejected" }));
  const state = new Map<string, ErpSyncState>([
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: "deadbeef" }],
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: hashDoc(ITEM) }],
    [syncKey(PO), { externalId: "PO-EXT", docHash: hashDoc(PO) }],
  ]);
  const results = await runSync(
    connector,
    [
      { doc: SUPPLIER, action: "update" }, // fails
      { doc: PO, action: "skip" }, // unchanged in the ERP — must stay skipped
    ],
    state,
  );
  assert.equal(results[0].status, "failed");
  assert.deepEqual(results[1], {
    localId: "po-1",
    kind: "purchase_order",
    status: "skipped",
    externalId: "PO-EXT",
  });
});

test("runSync passes the prior sync state through to connector.push on update", async () => {
  const connector = fakeConnector(() => ({ status: "updated", externalId: "SUP-EXT" }));
  const prior: ErpSyncState = { externalId: "SUP-EXT", docHash: "deadbeef" };
  const state = new Map<string, ErpSyncState>([[syncKey(SUPPLIER), prior]]);
  const results = await runSync(connector, [{ doc: SUPPLIER, action: "update" }], state);
  assert.equal(results[0].status, "updated");
  // The connector must see the prior state — that is what makes it PUT, not POST.
  assert.deepEqual(connector.existings, [prior]);
});

test("runSync fails a dependant whose dependency is entirely unknown", async () => {
  const connector = fakeConnector();
  const results = await runSync(connector, [{ doc: PO, action: "create" }], new Map());
  assert.equal(results[0].status, "failed");
  assert.match(results[0].error ?? "", /dependency missing: supplier:sup-1/);
  assert.equal(connector.pushed.length, 0);
});

test("runSync converts a connector throw into a failed result and continues", async () => {
  const item2: ErpItemDoc = { ...ITEM, localId: "item-2", partNumber: "PN-2" };
  const connector: ErpConnector = {
    id: "throwing",
    async ping() {
      return true;
    },
    async push(doc) {
      if (doc.localId === "item-1") throw new Error("socket hang up");
      return { localId: doc.localId, kind: doc.kind, status: "created", externalId: "EXT" };
    },
  };
  const results = await runSync(
    connector,
    [
      { doc: ITEM, action: "create" },
      { doc: item2, action: "create" },
    ],
    new Map(),
  );
  assert.deepEqual(results[0], {
    localId: "item-1",
    kind: "item",
    status: "failed",
    error: "socket hang up",
  });
  assert.equal(results[1].status, "created", "one bad doc must not abort the run");
});

// ---------------------------------------------------------------------------
// diffOwnedFields
// ---------------------------------------------------------------------------

test("diffOwnedFields ignores ERP-added decoration but catches a changed owned string", () => {
  const expected = toErpNextPayload(SUPPLIER);
  const decorated = {
    ...expected,
    // Typical Frappe decoration on every read-back — none of this is drift.
    name: "SUP-0042",
    owner: "Administrator",
    creation: "2026-06-01 08:30:00",
    modified: "2026-06-09 09:00:00",
    docstatus: 1,
  };
  assert.deepEqual(diffOwnedFields(expected, decorated), []);
  assert.deepEqual(
    diffOwnedFields(expected, { ...decorated, supplier_name: "Renamed Inside ERP" }),
    ["supplier_name"],
  );
});

test("diffOwnedFields treats numbers and numeric strings as equal (ERPNext field typing)", () => {
  assert.deepEqual(diffOwnedFields({ grand_total: 4200 }, { grand_total: "4200" }), []);
  assert.deepEqual(diffOwnedFields({ qty: "1" }, { qty: 1 }), []);
  // Leniency is value-equality, not type-blindness: a different amount is
  // still drift, and "" must not coerce to 0.
  assert.deepEqual(diffOwnedFields({ grand_total: 4200 }, { grand_total: "4300" }), ["grand_total"]);
  assert.deepEqual(diffOwnedFields({ grand_total: 0 }, { grand_total: "" }), ["grand_total"]);
});

test("diffOwnedFields tolerates ERP currency rounding up to half a cent", () => {
  // A derived rate of 100/3 echoed back rounded to 2 dp is the ERP's
  // precision, not a finance edit.
  assert.deepEqual(diffOwnedFields({ rate: 33.333333333333336 }, { rate: 33.33 }), []);
  assert.deepEqual(diffOwnedFields({ rate: 33.33 }, { rate: "33.333333" }), []);
  // A whole cent is beyond rounding — that is drift.
  assert.deepEqual(diffOwnedFields({ rate: 33.33 }, { rate: 33.32 }), ["rate"]);
});

test("diffOwnedFields compares string-vs-string strictly — no numeric coercion", () => {
  // "0042" -> "42" on a numeric-LOOKING reference field (cert ref, lot number)
  // is a genuine ERP-side edit; loose Number() equality would hide it.
  assert.deepEqual(diffOwnedFields({ aog_cert_ref: "0042" }, { aog_cert_ref: "42" }), [
    "aog_cert_ref",
  ]);
  assert.deepEqual(diffOwnedFields({ aog_cert_ref: "1e3" }, { aog_cert_ref: "1000" }), [
    "aog_cert_ref",
  ]);
  assert.deepEqual(diffOwnedFields({ aog_cert_ref: "0042" }, { aog_cert_ref: "0042" }), []);
});

test("diffOwnedFields compares child-table rows on the expected subset of keys", () => {
  const expected = toErpNextPayload(PO);
  // What ERPNext echoes back for the row we pushed: our keys (qty retyped to
  // a numeric string) plus its own per-row bookkeeping.
  const erpRow = {
    name: "a1b2c3", idx: 1, owner: "Administrator", parenttype: "Purchase Order",
    item_code: "H135-HYD-PUMP-01",
    qty: "1",
    rate: 4200,
  };
  assert.deepEqual(diffOwnedFields(expected, { ...expected, items: [erpRow] }), []);
  // Drift inside a key our row carries is caught despite the extra metadata…
  assert.deepEqual(
    diffOwnedFields(expected, { ...expected, items: [{ ...erpRow, rate: 4300 }] }),
    ["items"],
  );
  // …and so is a length change (a line added or removed ERP-side).
  assert.deepEqual(
    diffOwnedFields(expected, { ...expected, items: [erpRow, erpRow] }),
    ["items"],
  );
  assert.deepEqual(diffOwnedFields(expected, { ...expected, items: [] }), ["items"]);
});

test("diffOwnedFields returns the drifted key names sorted", () => {
  assert.deepEqual(diffOwnedFields({ b: 1, a: 2, c: 3 }, { b: 9, a: 9, c: 3 }), ["a", "b"]);
});

// ---------------------------------------------------------------------------
// reconcile
// ---------------------------------------------------------------------------

/** Scripted ErpReader that records which (kind, externalId) pairs were read. */
function fakeReader(
  respond: (kind: ErpDocKind, externalId: string) => ErpFetchResult,
): ErpReader & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async fetchDoc(kind, externalId) {
      reads.push(`${kind}:${externalId}`);
      return respond(kind, externalId);
    },
  };
}

test("isErpReader duck-types on fetchDoc — push-only connectors are not readers", () => {
  assert.equal(isErpReader(fakeReader(() => ({ status: "missing" }))), true);
  assert.equal(isErpReader(fakeConnector()), false);
  assert.equal(isErpReader(null), false);
  assert.equal(isErpReader({ fetchDoc: "not a function" }), false);
});

test("reconcile skips never-pushed docs — pending is the sync engine's business", async () => {
  const reader = fakeReader(() => ({ status: "found", payload: {} }));
  const state = new Map<string, ErpSyncState>([
    // Hash recorded but no externalId (e.g. an earlier create failed) — still pending.
    [syncKey(ITEM), { docHash: hashDoc(ITEM) }],
  ]);
  const findings = await reconcile(reader, [SUPPLIER, ITEM], state, toErpNextPayload);
  assert.deepEqual(findings, []);
  assert.equal(reader.reads.length, 0, "nothing mirrored, so nothing to read back");
});

test("reconcile yields clean/drifted/missing/error verdicts from read-backs", async () => {
  const state = new Map<string, ErpSyncState>([
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: hashDoc(SUPPLIER) }],
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: hashDoc(ITEM) }],
    [syncKey(PO), { externalId: "PO-EXT", docHash: hashDoc(PO) }],
    [syncKey(RECEIPT), { externalId: "RCPT-EXT", docHash: hashDoc(RECEIPT) }],
  ]);
  const reader = fakeReader((kind) => {
    switch (kind) {
      case "supplier": // exactly what we pushed, plus decoration → clean
        return {
          status: "found",
          payload: { ...toErpNextPayload(SUPPLIER), owner: "Administrator" },
        };
      case "item": // edited inside the ERP → drifted, fields sorted
        return {
          status: "found",
          payload: { ...toErpNextPayload(ITEM), item_name: "Edited", brand: "Knockoff" },
        };
      case "purchase_order": // deleted ERP-side
        return { status: "missing" };
      default: // the receipt read fails
        return { status: "error", error: "503 maintenance window" };
    }
  });

  const findings = await reconcile(reader, [SUPPLIER, ITEM, PO, RECEIPT], state, toErpNextPayload);
  assert.deepEqual(findings, [
    { kind: "supplier", localId: "sup-1", externalId: "SUP-EXT", verdict: "clean" },
    {
      kind: "item",
      localId: "item-1",
      externalId: "ITEM-EXT",
      verdict: "drifted",
      driftedFields: ["brand", "item_name"],
    },
    { kind: "purchase_order", localId: "po-1", externalId: "PO-EXT", verdict: "missing" },
    {
      kind: "purchase_receipt",
      localId: "rcpt-1",
      externalId: "RCPT-EXT",
      verdict: "error",
      error: "503 maintenance window",
    },
  ]);
  // Sequential, one read per mirrored doc, addressed by the ERP-side id.
  assert.deepEqual(reader.reads, [
    "supplier:SUP-EXT",
    "item:ITEM-EXT",
    "purchase_order:PO-EXT",
    "purchase_receipt:RCPT-EXT",
  ]);
});

test("reconcile converts a reader throw into an error finding and continues", async () => {
  const state = new Map<string, ErpSyncState>([
    [syncKey(SUPPLIER), { externalId: "SUP-EXT", docHash: hashDoc(SUPPLIER) }],
    [syncKey(ITEM), { externalId: "ITEM-EXT", docHash: hashDoc(ITEM) }],
  ]);
  const reader: ErpReader = {
    async fetchDoc(kind) {
      if (kind === "supplier") throw new Error("socket hang up");
      return { status: "found", payload: toErpNextPayload(ITEM) };
    },
  };
  const findings = await reconcile(reader, [SUPPLIER, ITEM], state, toErpNextPayload);
  assert.deepEqual(findings, [
    { kind: "supplier", localId: "sup-1", externalId: "SUP-EXT", verdict: "error", error: "socket hang up" },
    { kind: "item", localId: "item-1", externalId: "ITEM-EXT", verdict: "clean" },
  ]);
});

// ---------------------------------------------------------------------------
// ERPNextConnector
// ---------------------------------------------------------------------------

interface RecordedCall {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: string;
}

function fakeFetch(respond: (call: RecordedCall) => { status: number; json?: unknown; text?: string }) {
  const calls: RecordedCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: RecordedCall = {
      url: String(input),
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const r = respond(call);
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), {
      status: r.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { impl, calls };
}

const CONFIG = { baseUrl: "https://erp.example.com", apiKey: "key123", apiSecret: "sec456" };

test("ERPNextConnector creates via POST to the URL-encoded DocType resource", async () => {
  const { impl, calls } = fakeFetch(() => ({ status: 200, json: { data: { name: "PUR-ORD-2026-0001" } } }));
  const connector = new ERPNextConnector({ ...CONFIG, fetchImpl: impl });

  const result = await connector.push(PO);
  assert.deepEqual(result, {
    localId: "po-1",
    kind: "purchase_order",
    status: "created",
    externalId: "PUR-ORD-2026-0001", // extracted from data.name
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://erp.example.com/api/resource/Purchase%20Order");
  assert.equal(calls[0].headers.Authorization, "token key123:sec456");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.equal(calls[0].headers.Accept, "application/json");
});

test("ERPNextConnector updates via PUT to the existing externalId", async () => {
  const { impl, calls } = fakeFetch(() => ({ status: 200, json: { data: { name: "SUP-0042" } } }));
  const connector = new ERPNextConnector({ ...CONFIG, fetchImpl: impl });

  const result = await connector.push(SUPPLIER, { externalId: "SUP-0042", docHash: "deadbeef" });
  assert.equal(result.status, "updated");
  assert.equal(result.externalId, "SUP-0042");
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "https://erp.example.com/api/resource/Supplier/SUP-0042");
});

test("ERPNextConnector returns failed (never throws) on non-2xx and on network errors", async () => {
  const { impl } = fakeFetch(() => ({ status: 417, text: "DuplicateEntryError: Supplier exists" }));
  const failing = new ERPNextConnector({ ...CONFIG, fetchImpl: impl });
  const result = await failing.push(SUPPLIER);
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /^417 DuplicateEntryError/);

  const network = new ERPNextConnector({
    ...CONFIG,
    fetchImpl: (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch,
  });
  const down = await network.push(SUPPLIER);
  assert.equal(down.status, "failed");
  assert.equal(down.error, "ECONNREFUSED");
  assert.equal(await network.ping(), false);
});

test("ERPNextConnector fails a 2xx create whose body carries no data.name", async () => {
  // A created-but-unidentified document would duplicate on every later run —
  // the connector must surface it as a failure, not a silent success.
  const { impl } = fakeFetch(() => ({ status: 200, json: { data: {} } }));
  const connector = new ERPNextConnector({ ...CONFIG, fetchImpl: impl });
  const result = await connector.push(SUPPLIER);
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /no data\.name/);
  assert.equal(result.externalId, undefined);
});

test("ERPNextConnector.fetchDoc GETs the encoded resource and unwraps data", async () => {
  const { impl, calls } = fakeFetch(() => ({
    status: 200,
    json: { data: { supplier_name: "Heli Components OEM", owner: "Administrator" } },
  }));
  const connector = new ERPNextConnector({ ...CONFIG, fetchImpl: impl });
  assert.ok(isErpReader(connector), "the connector advertises read-back capability");

  const result = await connector.fetchDoc("purchase_order", "PUR-ORD-2026-0001");
  assert.deepEqual(result, {
    status: "found",
    payload: { supplier_name: "Heli Components OEM", owner: "Administrator" },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://erp.example.com/api/resource/Purchase%20Order/PUR-ORD-2026-0001");
  assert.equal(calls[0].headers.Authorization, "token key123:sec456");
});

test("ERPNextConnector.fetchDoc maps 404 to missing, other failures to error (never throws)", async () => {
  const gone = new ERPNextConnector({
    ...CONFIG,
    fetchImpl: fakeFetch(() => ({ status: 404, text: "Not Found" })).impl,
  });
  assert.deepEqual(await gone.fetchDoc("supplier", "SUP-0042"), { status: "missing" });

  const broken = new ERPNextConnector({
    ...CONFIG,
    fetchImpl: fakeFetch(() => ({ status: 500, text: "Internal Server Error" })).impl,
  });
  assert.deepEqual(await broken.fetchDoc("supplier", "SUP-0042"), {
    status: "error",
    error: "500 Internal Server Error", // status + body excerpt, like push failures
  });

  const down = new ERPNextConnector({
    ...CONFIG,
    fetchImpl: (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch,
  });
  assert.deepEqual(await down.fetchDoc("supplier", "SUP-0042"), {
    status: "error",
    error: "ECONNREFUSED",
  });
});

test("toErpNextPayload maps docs to plausible ERPNext fields with localId cross-refs", () => {
  const supplier = toErpNextPayload(SUPPLIER);
  assert.equal(supplier.supplier_name, "Heli Components OEM");
  assert.equal(supplier.supplier_type, "OEM");

  const item = toErpNextPayload(ITEM);
  assert.equal(item.item_code, "H135-HYD-PUMP-01");
  assert.equal(item.has_serial_no, 1);

  const po = toErpNextPayload(PO) as { items: { item_code: string; qty: number; rate: number }[] } & Record<string, unknown>;
  assert.equal(po.aog_supplier_local_id, "sup-1");
  assert.equal(po.schedule_date, "2026-06-01"); // date part of raisedAt
  assert.deepEqual(po.items, [{ item_code: "H135-HYD-PUMP-01", qty: 1, rate: 4200 }]);

  const receipt = toErpNextPayload(RECEIPT);
  assert.equal(receipt.aog_purchase_order_local_id, "po-1");
  assert.equal(receipt.aog_condition, "NEW");
  assert.equal(receipt.aog_cert_type, "FAA_8130_3");
});

// ---------------------------------------------------------------------------
// erpConnectorFromEnv — the enablement gate
// ---------------------------------------------------------------------------

test("erpConnectorFromEnv stays inert until all three variables are present", () => {
  assert.equal(erpConnectorFromEnv({}), null);
  assert.equal(erpConnectorFromEnv({ ERPNEXT_URL: "https://erp.example.com" }), null);
  assert.equal(
    erpConnectorFromEnv({
      ERPNEXT_URL: "https://erp.example.com",
      ERPNEXT_API_KEY: "",
      ERPNEXT_API_SECRET: "s",
    }),
    null,
  );
  const connector = erpConnectorFromEnv({
    ERPNEXT_URL: "https://erp.example.com",
    ERPNEXT_API_KEY: "k",
    ERPNEXT_API_SECRET: "s",
  });
  assert.ok(connector);
  assert.equal(connector.id, "erpnext");
});
