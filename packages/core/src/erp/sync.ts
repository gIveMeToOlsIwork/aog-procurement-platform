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
 *  - A dependant whose dependency *failed earlier in this run* is failed
 *    without being pushed, so the cascade is explicit, not an ERP 4xx.
 *  - A dependency counts as satisfied when it was skipped/created/updated in
 *    this run, or when prior state already holds its externalId. A dependency
 *    nobody has ever heard of (not in the plan, not in state) fails the
 *    dependant too — pushing it would only bounce off the ERP.
 *  - A connector throw is converted into a failed result; one bad document
 *    must not abort the rest of the run.
 */
export async function runSync(
  connector: ErpConnector,
  plan: readonly SyncPlanEntry[],
  state: ReadonlyMap<string, ErpSyncState>,
): Promise<ErpPushResult[]> {
  const results: ErpPushResult[] = [];
  /** Outcome of each document handled so far in this run, by sync key. */
  const outcomes = new Map<string, ErpPushResult["status"]>();

  for (const { doc, action } of plan) {
    const key = syncKey(doc);

    let blocked: ErpPushResult | undefined;
    for (const depKey of dependencyKeys(doc)) {
      const ranStatus = outcomes.get(depKey);
      const satisfiedByRun = ranStatus !== undefined && ranStatus !== "failed";
      const satisfiedByState = state.get(depKey)?.externalId !== undefined;
      if (ranStatus === "failed") {
        blocked = {
          localId: doc.localId,
          kind: doc.kind,
          status: "failed",
          error: `dependency failed: ${depKey}`,
        };
        break;
      }
      if (!satisfiedByRun && !satisfiedByState) {
        blocked = {
          localId: doc.localId,
          kind: doc.kind,
          status: "failed",
          error: `dependency missing: ${depKey} (not in plan or prior sync state)`,
        };
        break;
      }
    }
    if (blocked) {
      results.push(blocked);
      outcomes.set(key, blocked.status);
      continue;
    }

    if (action === "skip") {
      const result: ErpPushResult = {
        localId: doc.localId,
        kind: doc.kind,
        status: "skipped",
        externalId: state.get(key)?.externalId,
      };
      results.push(result);
      outcomes.set(key, result.status);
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
    outcomes.set(key, result.status);
  }

  return results;
}
