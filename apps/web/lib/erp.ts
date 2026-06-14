/**
 * ERP system-of-record sync (Phase 4, final bullet) — projection + runner.
 *
 * The roadmap's last Phase-4 item is the honest admission that a procurement
 * platform does not replace the company's books: an adopted ERP (ERPNext)
 * stays the FINANCIAL system of record while this platform stays the
 * OPERATIONAL one. The integration is therefore a one-way mirror — we push
 * suppliers, the parts master, committed purchase orders and their receipts
 * outbound; we never read financial truth back. `@aog/core`'s erp module owns
 * the connector, hashing and planning (framework-agnostic, no Prisma); this
 * module is the edge that projects Prisma rows into `ErpDoc`s and persists
 * sync outcomes into `ErpSyncRecord`, exactly as docs/ARCHITECTURE.md §4
 * places DB↔core translation.
 *
 * Design notes:
 *  - Idempotent by content hash: `ErpSyncRecord.docHash` is the hash of the
 *    projected document at last SUCCESSFUL push. `planSync` re-pushes only
 *    when the current projection hashes differently, so running "Sync now"
 *    twice is free and a crashed run resumes where it left off.
 *  - Dependency-ordered: `loadErpDocs` emits suppliers → items → purchase
 *    orders → receipts, so a PO never lands in the ERP before the supplier
 *    and item documents it references.
 *  - Gated like the Phase-3 autonomy providers: `erpConnectorFromEnv` returns
 *    null until ERPNEXT_URL / ERPNEXT_API_KEY / ERPNEXT_API_SECRET are set,
 *    and every entry point degrades to "configured: false" instead of erroring.
 */

import type {
  ErpDoc,
  ErpDocKind,
  ErpItemDoc,
  ErpPurchaseOrderDoc,
  ErpPurchaseReceiptDoc,
  ErpPushResult,
  ErpSupplierDoc,
  ErpSyncState,
  ReconcileFinding,
} from "@aog/core";
import {
  erpConnectorFromEnv,
  hashDoc,
  isErpReader,
  planSync,
  reconcile,
  runSync,
  syncKey,
  toErpNextPayload,
} from "@aog/core";

import { prisma } from "@/lib/db";
import { fromDbToken, toDbToken } from "@/lib/domain";

// --- Token conventions -------------------------------------------------------

/**
 * Core speaks lower_snake (`"purchase_order"`), the DB stores UPPER_SNAKE
 * (`ErpSyncRecord.entityKind = "PURCHASE_ORDER"`). Same convention as dispatch
 * provider/status tokens, so we reuse the shared to/from helpers.
 */
const kindToDb = (kind: ErpDocKind): string => toDbToken(kind);
const kindFromDb = (entityKind: string): ErpDocKind => fromDbToken(entityKind) as ErpDocKind;

/** Stable iteration order for per-kind rollups (matches the push dependency order). */
export const ERP_DOC_KINDS: readonly ErpDocKind[] = [
  "supplier",
  "item",
  "purchase_order",
  "purchase_receipt",
];

/**
 * PO statuses that are financial facts. DRAFT / PENDING_APPROVAL are intent,
 * not commitment — pushing them would invent liabilities in the books that
 * approval may still veto. CANCELLED is excluded for the same reason: it never
 * became (or no longer is) money owed. APPROVED is the moment the spend is
 * authorised, so that is where the mirror starts.
 */
const FINANCIAL_PO_STATUSES = ["APPROVED", "ORDERED", "RECEIVED"] as const;

/**
 * Supplier kind / PO priority live in the DB as free `String`s, so coerce
 * defensively (same rationale as the projection in lib/network.ts): an
 * out-of-vocabulary value must not leak into the ERP document.
 */
const SUPPLIER_KINDS = new Set(["OEM", "DISTRIBUTOR", "BROKER"]);
const toSupplierKind = (value: string): ErpSupplierDoc["supplierKind"] =>
  SUPPLIER_KINDS.has(value) ? (value as ErpSupplierDoc["supplierKind"]) : "DISTRIBUTOR";

const PRIORITIES = new Set(["AOG", "CRITICAL", "ROUTINE"]);
const toPriority = (value: string | null | undefined): ErpPurchaseOrderDoc["priority"] =>
  value && PRIORITIES.has(value) ? (value as ErpPurchaseOrderDoc["priority"]) : "ROUTINE";

// --- Projection: Prisma -> ErpDoc[] ------------------------------------------

/**
 * Project the live database into the documents the ERP mirror maintains, in
 * dependency order. Scope decisions:
 *
 *  - ALL suppliers: a supplier on file is master data the financial system
 *    needs before any PO referencing it can post, and there is no "draft"
 *    state on a supplier to wait out.
 *  - ALL parts: the parts master is system-of-record material — item documents
 *    must exist in the ERP for receipts/valuation regardless of whether a part
 *    has been bought yet.
 *  - PurchaseOrders only in APPROVED | ORDERED | RECEIVED (see
 *    FINANCIAL_PO_STATUSES — drafts/pending aren't financial facts yet,
 *    CANCELLED never was). Each PO carries its single requisition line; the
 *    DB stores only the PO total, so unitPrice is derived as
 *    totalPrice / max(1, quantity).
 *  - GoodsReceipts only for those POs (a receipt against an unpushed PO could
 *    not post anyway), carrying the airworthiness evidence (condition, cert)
 *    so the financial record preserves the compliance trail.
 *
 * `localId` is always the Prisma row id — the stable join key back into
 * `ErpSyncRecord.entityId`.
 */
export async function loadErpDocs(): Promise<ErpDoc[]> {
  const [suppliers, parts, pos] = await Promise.all([
    prisma.supplier.findMany({
      select: { id: true, name: true, kind: true },
    }),
    prisma.part.findMany({
      select: {
        id: true,
        partNumber: true,
        description: true,
        manufacturer: true,
        serialized: true,
      },
    }),
    // POs in financial scope, with the requisition line (part + qty), the AOG
    // priority context, and the 1:1 receipt — one query, no per-row round trips.
    prisma.purchaseOrder.findMany({
      where: { status: { in: [...FINANCIAL_PO_STATUSES] } },
      select: {
        id: true,
        supplierId: true,
        totalPrice: true,
        createdAt: true,
        requisition: {
          select: {
            quantity: true,
            part: { select: { id: true, partNumber: true } },
            aogEvent: { select: { priority: true } },
          },
        },
        receipt: {
          select: {
            id: true,
            poId: true,
            receivedAt: true,
            condition: true,
            certType: true,
            certRef: true,
          },
        },
      },
    }),
  ]);

  const supplierDocs: ErpSupplierDoc[] = suppliers.map((s) => ({
    kind: "supplier",
    localId: s.id,
    name: s.name,
    supplierKind: toSupplierKind(s.kind),
  }));

  const itemDocs: ErpItemDoc[] = parts.map((p) => ({
    kind: "item",
    localId: p.id,
    partNumber: p.partNumber,
    description: p.description,
    manufacturer: p.manufacturer,
    serialized: p.serialized,
  }));

  const poDocs: ErpPurchaseOrderDoc[] = pos.map((po) => {
    const quantity = po.requisition.quantity;
    return {
      kind: "purchase_order",
      localId: po.id,
      supplierLocalId: po.supplierId,
      // The items this PO's lines reference — runSync gates the PO on them the
      // same way it gates on the supplier (a failed Item push fails the PO).
      itemLocalIds: [po.requisition.part.id],
      lines: [
        {
          partNumber: po.requisition.part.partNumber,
          quantity,
          // The DB records the PO total, not a unit price; derive it. max(1, n)
          // guards a zero-quantity row from producing Infinity in the books,
          // and rounding to cents keeps the value inside what an ERP's
          // currency precision can echo back (reconciliation compares it).
          unitPrice: Math.round((po.totalPrice / Math.max(1, quantity)) * 100) / 100,
        },
      ],
      totalPrice: po.totalPrice,
      raisedAt: po.createdAt.toISOString(),
      // Routine requisitions have no AOG event — they are, by definition, ROUTINE.
      priority: toPriority(po.requisition.aogEvent?.priority),
    };
  });

  // Receipt condition/cert tokens are validated at write time (receiveGoods
  // rejects anything outside the vocabulary), so the casts here are safe.
  const receiptDocs: ErpPurchaseReceiptDoc[] = pos
    .filter((po) => po.receipt !== null)
    .map((po) => {
      const r = po.receipt!;
      return {
        kind: "purchase_receipt",
        localId: r.id,
        purchaseOrderLocalId: r.poId,
        receivedAt: r.receivedAt.toISOString(),
        condition: r.condition as ErpPurchaseReceiptDoc["condition"],
        certType: r.certType as ErpPurchaseReceiptDoc["certType"],
        certRef: r.certRef,
      };
    });

  // Dependency order: a connector pushing sequentially never references a
  // document the ERP hasn't seen yet.
  return [...supplierDocs, ...itemDocs, ...poDocs, ...receiptDocs];
}

// --- Sync state: ErpSyncRecord -> Map ----------------------------------------

/**
 * Load the persisted mirror state keyed by `syncKey` (`${kind}:${localId}`).
 *
 * Only SYNCED rows contribute their `docHash`: a FAILED row's hash describes a
 * document the ERP never accepted, so letting it match would make `planSync`
 * "skip" an entity that was never pushed. FAILED rows still carry their
 * `externalId` (if a prior push created the remote doc before a later one
 * failed) so the retry updates rather than duplicates.
 */
export async function loadErpSyncState(): Promise<Map<string, ErpSyncState>> {
  const records = await prisma.erpSyncRecord.findMany({
    select: { entityKind: true, entityId: true, externalId: true, docHash: true, status: true },
  });

  const state = new Map<string, ErpSyncState>();
  for (const rec of records) {
    const key = syncKey({ kind: kindFromDb(rec.entityKind), localId: rec.entityId });
    state.set(key, {
      externalId: rec.externalId ?? undefined,
      // "" never equals a real content hash, so FAILED entities always re-plan.
      docHash: rec.status === "SYNCED" ? rec.docHash : "",
    });
  }
  return state;
}

// --- Status rollup (dashboard projection) ------------------------------------

export interface ErpStatus {
  /** Whether the ERPNEXT_* env vars are set — the gate for the whole mirror. */
  configured: boolean;
  /** Per-kind sync posture, computed by planning against the CURRENT docs. */
  counts: Record<ErpDocKind, { synced: number; pending: number; failed: number }>;
  /** Last recorded failure per entity, with a human label for the dashboard. */
  failures: Array<{ kind: ErpDocKind; localId: string; label: string; error: string }>;
  /** Most recent successful push, null when nothing has ever synced. */
  lastSyncedAt: Date | null;
  /** Total documents currently in mirror scope. */
  total: number;
}

/** Human label for a projected doc — what a person scans the failure list by. */
const docLabel = (doc: ErpDoc): string => {
  switch (doc.kind) {
    case "supplier":
      return doc.name;
    case "item":
      return doc.partNumber;
    case "purchase_order":
      return `PO ${doc.localId}`;
    case "purchase_receipt":
      return `Receipt for PO ${doc.purchaseOrderLocalId}`;
  }
};

/**
 * Compute the dashboard rollup WITHOUT pushing anything: plan the current
 * projection against the persisted state and bucket the verdicts — "skip"
 * means the mirror already holds this content (synced), create/update means
 * it drifted or is new (pending). Failures come straight from FAILED
 * `ErpSyncRecord` rows (a failed entity also re-plans as pending — both facts
 * are true and both are shown).
 */
export async function getErpStatus(): Promise<ErpStatus> {
  const [docs, records] = await Promise.all([
    loadErpDocs(),
    // One scan serves all three needs below (state map, failure list, last sync)
    // — collapses what were three separate ErpSyncRecord queries on this hot,
    // force-dynamic route. loadErpSyncState() keeps its own query for the sync /
    // reconcile callers; here we derive the same state inline to avoid re-reading.
    prisma.erpSyncRecord.findMany({
      select: {
        entityKind: true,
        entityId: true,
        externalId: true,
        docHash: true,
        status: true,
        error: true,
        lastSyncedAt: true,
      },
    }),
  ]);

  // State map — mirrors loadErpSyncState(): only SYNCED rows contribute a hash.
  const state = new Map<string, ErpSyncState>();
  for (const rec of records) {
    state.set(syncKey({ kind: kindFromDb(rec.entityKind), localId: rec.entityId }), {
      externalId: rec.externalId ?? undefined,
      docHash: rec.status === "SYNCED" ? rec.docHash : "",
    });
  }
  const failedRows = records.filter((r) => r.status === "FAILED");
  const lastSyncedAt = records.reduce<Date | null>(
    (max, r) =>
      r.status === "SYNCED" && r.lastSyncedAt && (!max || r.lastSyncedAt > max) ? r.lastSyncedAt : max,
    null,
  );

  const counts = Object.fromEntries(
    ERP_DOC_KINDS.map((k) => [k, { synced: 0, pending: 0, failed: 0 }]),
  ) as ErpStatus["counts"];

  for (const entry of planSync(docs, state)) {
    const bucket = counts[entry.doc.kind];
    if (entry.action === "skip") bucket.synced += 1;
    else bucket.pending += 1;
  }

  const docByKey = new Map(docs.map((d) => [syncKey(d), d]));
  const failures: ErpStatus["failures"] = [];
  for (const row of failedRows) {
    const kind = kindFromDb(row.entityKind);
    // entityKind is a free String column — a row outside the vocabulary must
    // not crash the rollup (same defensive posture as supplierKind/priority).
    if (!ERP_DOC_KINDS.includes(kind)) continue;
    const doc = docByKey.get(syncKey({ kind, localId: row.entityId }));
    counts[kind].failed += 1;
    failures.push({
      kind,
      localId: row.entityId,
      // An entity that left mirror scope (e.g. its PO was cancelled) no longer
      // projects a doc — fall back to the raw id rather than dropping the row.
      label: doc ? docLabel(doc) : row.entityId,
      error: row.error ?? "Unknown ERP push failure",
    });
  }

  return {
    configured: erpConnectorFromEnv(process.env) !== null,
    counts,
    failures,
    lastSyncedAt,
    total: docs.length,
  };
}

// --- Sync runner ---------------------------------------------------------------

/**
 * In-flight guard: two overlapping runs would both plan "create" for the same
 * never-pushed document and POST it twice — a duplicate in the FINANCIAL
 * system of record. Concurrent callers (double-clicked "Sync now", two tabs)
 * therefore coalesce onto the run already in flight instead of starting a
 * second one. Module scope is per server process, which matches the blast
 * radius: it is this process's pushes we are serialising.
 */
let inFlightSync: Promise<{ configured: boolean; results?: ErpPushResult[] }> | null = null;

export function runErpSync(): Promise<{ configured: boolean; results?: ErpPushResult[] }> {
  if (inFlightSync) return inFlightSync;
  inFlightSync = runErpSyncOnce().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

/**
 * Run one outbound sync pass: project, plan, push, persist. Safe to call when
 * unconfigured (returns `{ configured: false }` — the UI renders the gate
 * banner instead). Persistence rules per push result:
 *
 *  - created/updated → upsert SYNCED with the CURRENT doc's hash, the ERP's
 *    externalId, error cleared. The hash is what makes the next run skip.
 *  - failed → upsert FAILED with the error, but NEVER a matching docHash
 *    ("" on first sight, untouched on update) so the entity stays pending and
 *    the next run retries it.
 *  - skipped → no write at all: the existing SYNCED row already tells the truth.
 */
async function runErpSyncOnce(): Promise<{ configured: boolean; results?: ErpPushResult[] }> {
  const connector = erpConnectorFromEnv(process.env);
  if (!connector) return { configured: false };

  const [docs, state] = await Promise.all([loadErpDocs(), loadErpSyncState()]);
  const plan = planSync(docs, state);
  const results = await runSync(connector, plan, state);

  const docByKey = new Map(docs.map((d) => [syncKey(d), d]));
  const now = new Date();

  for (const result of results) {
    const entityKind = kindToDb(result.kind);
    const where = { entityKind_entityId: { entityKind, entityId: result.localId } };

    if (result.status === "created" || result.status === "updated") {
      const doc = docByKey.get(syncKey({ kind: result.kind, localId: result.localId }));
      if (!doc) continue; // a result for a doc we never projected — nothing to record
      const docHash = hashDoc(doc);
      await prisma.erpSyncRecord.upsert({
        where,
        create: {
          entityKind,
          entityId: result.localId,
          externalId: result.externalId ?? null,
          docHash,
          status: "SYNCED",
          error: null,
          lastSyncedAt: now,
        },
        update: {
          externalId: result.externalId ?? null,
          docHash,
          status: "SYNCED",
          error: null,
          lastSyncedAt: now,
        },
      });
    } else if (result.status === "failed") {
      await prisma.erpSyncRecord.upsert({
        where,
        create: {
          entityKind,
          entityId: result.localId,
          externalId: result.externalId ?? null,
          docHash: "", // never a real hash — keeps the entity pending for retry
          status: "FAILED",
          error: result.error ?? "Unknown ERP push failure",
          lastSyncedAt: now,
        },
        update: {
          // docHash deliberately untouched: it still describes the last content
          // the ERP actually accepted, which is what change detection needs.
          status: "FAILED",
          error: result.error ?? "Unknown ERP push failure",
          lastSyncedAt: now,
          // Only overwrite externalId when this attempt produced one.
          ...(result.externalId ? { externalId: result.externalId } : {}),
        },
      });
    }
    // "skipped": leave the existing record untouched.
  }

  return { configured: true, results };
}

// --- Reconciliation (inbound read-back) ----------------------------------------

/**
 * The mirror's one inbound concern. The platform is the OPERATIONAL system of
 * record; the ERP is the informed FINANCIAL mirror — so reconciliation is pure
 * DETECTION: read back every document we previously pushed and ask whether
 * finance has edited or deleted it ERP-side. We never import ERP edits.
 * `repairErpMirror` below resolves drift the only doctrinally-sound way:
 * re-assert local truth OUTBOUND (invalidate the stored hash so the next sync
 * re-pushes; missing documents also lose their externalId so they re-create).
 */

/** A core reconcile finding plus the human label the dashboard scans by. */
export type LabelledReconcileFinding = ReconcileFinding & { label: string };

export interface ErpReconciliationReport {
  /** Same gate as the rest of the mirror — the ERPNEXT_* env vars. */
  configured: boolean;
  /** Raw core findings enriched with a human label (docLabel pattern). */
  findings: LabelledReconcileFinding[];
  /** Findings bucketed by verdict. */
  counts: { clean: number; drifted: number; missing: number; error: number };
  /** Documents actually read back from the ERP (= findings.length). */
  checked: number;
  /**
   * In-scope docs NOT reconciled: never pushed (no externalId), or carrying a
   * local edit the sync hasn't pushed yet (current hash ≠ last-pushed hash).
   * Both are the outbound sync's pending work — auditing them would misreport
   * our own unsynced edits as ERP-side drift.
   */
  skipped: number;
}

/**
 * Read back the mirror and report drift. READ-ONLY by design — no DB writes,
 * no ERP writes; rendering this report any number of times changes nothing.
 * One ERP read per previously-pushed document, so cost scales with mirror
 * size, not with how often anyone looks.
 */
export async function runErpReconciliation(): Promise<ErpReconciliationReport> {
  const connector = erpConnectorFromEnv(process.env);
  // The connector must also be a reader: an outbound-only connector cannot
  // reconcile, so it degrades to the same "configured: false" gate as no
  // connector at all.
  if (!connector || !isErpReader(connector)) {
    return {
      configured: false,
      findings: [],
      counts: { clean: 0, drifted: 0, missing: 0, error: 0 },
      checked: 0,
      skipped: 0,
    };
  }

  const [docs, state] = await Promise.all([loadErpDocs(), loadErpSyncState()]);

  // Audit only documents whose CURRENT content is what we last pushed. A doc
  // with a pending local edit (hash drifted locally) would diff against the
  // ERP and read as "drifted" even though nobody touched it ERP-side — that
  // edit belongs to the next sync, not to this audit. With this filter,
  // "drifted" genuinely means "edited inside the ERP since our push".
  const settled = docs.filter((d) => {
    const s = state.get(syncKey(d));
    return s?.externalId !== undefined && s.docHash === hashDoc(d);
  });
  const findings = await reconcile(connector, settled, state, toErpNextPayload);

  const docByKey = new Map(docs.map((d) => [syncKey(d), d]));
  const labelled: LabelledReconcileFinding[] = findings.map((f) => {
    const doc = docByKey.get(syncKey({ kind: f.kind, localId: f.localId }));
    // A finding for a doc that left projection scope falls back to the raw id
    // — same posture as the failure list in getErpStatus.
    return { ...f, label: doc ? docLabel(doc) : f.localId };
  });

  const counts = { clean: 0, drifted: 0, missing: 0, error: 0 };
  for (const f of findings) counts[f.verdict] += 1;

  // Everything filtered out above — never pushed, or locally edited since the
  // last push — is the outbound sync's pending work, not drift.
  const skipped = docs.length - settled.length;

  return { configured: true, findings: labelled, counts, checked: findings.length, skipped };
}

/**
 * In-flight guard, same pattern (and rationale) as runErpSync: two overlapping
 * repairs would double-invalidate sync records and race their re-push passes.
 * Concurrent callers coalesce onto the repair already in flight.
 */
let inFlightRepair: Promise<{
  configured: boolean;
  repaired: number;
  results?: ErpPushResult[];
}> | null = null;

export function repairErpMirror(): Promise<{
  configured: boolean;
  repaired: number;
  results?: ErpPushResult[];
}> {
  if (inFlightRepair) return inFlightRepair;
  inFlightRepair = repairErpMirrorOnce().finally(() => {
    inFlightRepair = null;
  });
  return inFlightRepair;
}

/**
 * Repair = re-assert local truth outbound. Per finding:
 *
 *  - drifted → blank the record's docHash (externalId kept), so the next sync
 *    plans an UPDATE and overwrites the ERP-side edit with our projection.
 *  - missing → blank docHash AND clear externalId, so the next sync plans a
 *    CREATE and the document re-materialises in the ERP.
 *  - clean / error → untouched. A read error is not evidence of drift;
 *    invalidating on it would re-push documents that may be perfectly fine.
 *
 * Then run the existing outbound sync to land the re-pushes immediately. (If
 * an unrelated sync was already in flight, runErpSync coalesces onto it and
 * the blanked hashes guarantee the FOLLOWING sync re-pushes — local truth
 * still wins, just one run later.) Nothing is ever imported from the ERP.
 */
async function repairErpMirrorOnce(): Promise<{
  configured: boolean;
  repaired: number;
  results?: ErpPushResult[];
}> {
  const report = await runErpReconciliation();
  if (!report.configured) return { configured: false, repaired: 0 };

  for (const finding of report.findings) {
    if (finding.verdict !== "drifted" && finding.verdict !== "missing") continue;
    // updateMany, not update: a finding's record was loaded moments ago, but a
    // concurrent delete must degrade to "nothing to invalidate", not a throw.
    await prisma.erpSyncRecord.updateMany({
      where: { entityKind: kindToDb(finding.kind), entityId: finding.localId },
      data:
        finding.verdict === "drifted"
          ? { docHash: "" } // keeps externalId → next sync PUTs the local truth back
          : { docHash: "", externalId: null }, // missing → next sync POSTs anew
    });
  }

  const repaired = report.counts.drifted + report.counts.missing;
  const { results } = await runErpSync();
  return { configured: true, repaired, results };
}
