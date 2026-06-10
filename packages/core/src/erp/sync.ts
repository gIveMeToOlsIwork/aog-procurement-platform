/**
 * Outbound ERP sync engine (Phase 4) — pure planning + a thin sequential
 * runner. Three properties make repeated runs safe against a live ERP:
 *
 *  - Idempotence: a stable content hash (hashDoc) decides whether a document
 *    changed since the last push, so unchanged docs are skipped, changed docs
 *    are updated in place, and only genuinely new docs are created.
 *  - Dependency order: ERPs reject a Purchase Order naming an unknown
 *    Supplier/Item, so planSync tiers masters before transactions
 *    (suppliers & items → purchase orders → purchase receipts).
 *  - Failure containment: runSync never lets a failed dependency cascade
 *    into half-created downstream documents — the dependant fails fast with
 *    a clear error instead of leaving the ERP referencing a ghost.
 */

import type { ErpConnector } from "./connector.ts";
import type { ErpDoc, ErpPushResult, ErpSyncState } from "./types.ts";

/** Canonical identity of a document in sync state: `<kind>:<localId>`. */
export function syncKey(doc: Pick<ErpDoc, "kind" | "localId">): string {
  return `${doc.kind}:${doc.localId}`;
}

/**
 * Stable content hash of a document. Canonicalises by JSON-stringifying with
 * recursively sorted object keys (so property insertion order is irrelevant),
 * then FNV-1a 32-bit over the canonical string. Deliberately not node:crypto
 * — this must run in any JS runtime, and we need change *detection*, not
 * cryptographic strength.
 */
export function hashDoc(doc: ErpDoc): string {
  return fnv1a32(canonicalize(doc)).toString(16).padStart(8, "0");
}

/** JSON.stringify with object keys sorted recursively (arrays keep order). */
function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`);
  return `{${entries.join(",")}}`;
}

/** FNV-1a, 32-bit: tiny, deterministic, dependency-free. */
function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    // hash *= 16777619, in 32-bit arithmetic without BigInt:
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
  }
  return hash >>> 0;
}

export interface SyncPlanEntry {
  doc: ErpDoc;
  action: "create" | "update" | "skip";
}

/** Masters before transactions: ERPNext links PO→Supplier/Item, Receipt→PO. */
const TIER: Record<ErpDoc["kind"], number> = {
  supplier: 0,
  item: 0,
  purchase_order: 1,
  purchase_receipt: 2,
};

/**
 * Decide what to do with each document and in what order. Ordering is by
 * dependency tier (stable within a tier — input order is preserved, so
 * callers control intra-tier sequence). The action comes from comparing the
 * current content hash against prior sync state:
 *
 *  - skip:   already in the ERP (externalId known) with the same hash;
 *  - update: already in the ERP but the content changed;
 *  - create: never pushed, or pushed without ever learning an externalId.
 */
export function planSync(
  docs: readonly ErpDoc[],
  state: ReadonlyMap<string, ErpSyncState>,
): SyncPlanEntry[] {
  const tiers: SyncPlanEntry[][] = [[], [], []];
  for (const doc of docs) {
    const existing = state.get(syncKey(doc));
    const action: SyncPlanEntry["action"] =
      existing?.externalId === undefined
        ? "create"
        : existing.docHash === hashDoc(doc)
          ? "skip"
          : "update";
    tiers[TIER[doc.kind]].push({ doc, action });
  }
  return tiers.flat();
}

/** The sync-state keys a transactional document depends on, if any. */
function dependencyKeys(doc: ErpDoc): string[] {
  switch (doc.kind) {
    case "purchase_order":
      // The ERP links a PO to its Supplier *and* each line's Item — a failed
      // push of either would make the PO bounce with a 4xx, so both gate it.
      return [`supplier:${doc.supplierLocalId}`, ...doc.itemLocalIds.map((id) => `item:${id}`)];
    case "purchase_receipt":
      return [`purchase_order:${doc.purchaseOrderLocalId}`];
    default:
      return [];
  }
}

/**
 * Execute a plan sequentially (dependency order matters, so no fan-out here —
 * unlike gatherQuotes, where every connector is independent).
 *
 *  - "skip" entries never touch the connector; they echo the known externalId.
 *    They are also never dependency-gated: skip means this exact content is
 *    already in the ERP, so nothing about a dependency's push this run can
 *    invalidate it.
 *  - Dependency gating asks one question: does the dependency EXIST in the
 *    ERP? Satisfied by prior state holding its externalId, or by a
 *    created/updated/skipped outcome this run. A failed *create* of a
 *    never-pushed dependency blocks the dependant ("dependency failed" — the
 *    ERP would bounce the link); but a failed *update* of a dependency that
 *    already exists does not — the document is there, merely stale, and the
 *    dependant's link still validates. A dependency nobody has ever heard of
 *    (not in the plan, not in state) blocks too ("dependency missing").
 *  - A connector throw is converted into a failed result; one bad document
 *    must not abort the rest of the run.
 */
export async function runSync(
  connector: ErpConnector,
  plan: readonly SyncPlanEntry[],
  state: ReadonlyMap<string, ErpSyncState>,
): Promise<ErpPushResult[]> {
  const results: ErpPushResult[] = [];
  /**
   * Outcome of each document handled so far in this run, by sync key.
   * Existence is monotonic: once a doc succeeded (created/updated/skipped) it
   * exists ERP-side, so a later failed duplicate entry in a hand-built plan
   * must not overwrite that and re-block dependants.
   */
  const outcomes = new Map<string, ErpPushResult["status"]>();
  const recordOutcome = (key: string, status: ErpPushResult["status"]) => {
    const prev = outcomes.get(key);
    if (prev === undefined || prev === "failed") outcomes.set(key, status);
  };

  for (const { doc, action } of plan) {
    const key = syncKey(doc);

    if (action === "skip") {
      const result: ErpPushResult = {
        localId: doc.localId,
        kind: doc.kind,
        status: "skipped",
        externalId: state.get(key)?.externalId,
      };
      results.push(result);
      recordOutcome(key, result.status);
      continue;
    }

    let blocked: ErpPushResult | undefined;
    for (const depKey of dependencyKeys(doc)) {
      // Exists ERP-side already, or was pushed/confirmed earlier this run —
      // a failed *update* still leaves the document there for links to hit.
      const existsInErp = state.get(depKey)?.externalId !== undefined;
      const ranStatus = outcomes.get(depKey);
      const pushedThisRun = ranStatus !== undefined && ranStatus !== "failed";
      if (existsInErp || pushedThisRun) continue;
      blocked = {
        localId: doc.localId,
        kind: doc.kind,
        status: "failed",
        error:
          ranStatus === "failed"
            ? `dependency failed: ${depKey}`
            : `dependency missing: ${depKey} (not in plan or prior sync state)`,
      };
      break;
    }
    if (blocked) {
      results.push(blocked);
      recordOutcome(key, blocked.status);
      continue;
    }

    let result: ErpPushResult;
    try {
      result = await connector.push(doc, state.get(key));
    } catch (err) {
      // Connectors shouldn't throw, but a misbehaving one must not abort the run.
      result = {
        localId: doc.localId,
        kind: doc.kind,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    results.push(result);
    recordOutcome(key, result.status);
  }

  return results;
}
