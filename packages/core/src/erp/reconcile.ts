/**
 * Inbound ERP reconciliation — detection only, never mutation. The platform
 * stays authoritative (sync.ts pushes our truth outward); reconciliation
 * answers one audit question: "does the ERP still hold what we pushed?".
 * Somebody editing a mirrored Purchase Order inside the ERP, or deleting a
 * Supplier we still reference, is invisible to the outbound hash check —
 * hashDoc only detects *our* changes. So we read each pushed document back
 * and diff it against what we would push today.
 *
 * Two deliberate asymmetries keep this honest:
 *
 *  - We only diff the fields WE own. ERPs decorate every document with their
 *    own metadata (owner, creation, modified, docstatus, child-row names…);
 *    none of that is drift. diffOwnedFields therefore walks the keys of OUR
 *    payload and ignores everything else, recursively — including inside
 *    child-table rows, where ERPNext adds per-row bookkeeping.
 *  - Never-pushed documents are skipped, not flagged. A doc without an
 *    externalId is *pending*, which is the sync engine's business
 *    (planSync will say "create"); reconciliation only audits what is
 *    supposed to already be mirrored.
 */

import type { ErpReader } from "./connector.ts";
import { syncKey } from "./sync.ts";
import type { ErpDoc, ErpDocKind, ErpFetchResult, ErpSyncState } from "./types.ts";

export type ReconcileVerdict = "clean" | "drifted" | "missing" | "error";

/** One audited document: what we expected ERP-side, and what we found. */
export interface ReconcileFinding {
  kind: ErpDocKind;
  localId: string;
  externalId: string;
  verdict: ReconcileVerdict;
  driftedFields?: string[]; // only when drifted — the owned fields that differ
  error?: string; // only when error
}

/**
 * Compare the payload we would push (`expected`) against what the ERP holds
 * (`actual`), returning the top-level keys of `expected` that differ, sorted.
 * "Owned" means: keys present in `expected` — keys the ERP added on its own
 * are ignored at every depth, because they are decoration, not drift.
 *
 * Comparison rules, chosen for how ERPs actually echo documents back:
 *
 *  - Arrays match on length plus element-wise comparison of the EXPECTED
 *    subset: a child-table row only has to agree on the keys our row carries
 *    (the ERP adds name/idx/owner per row). A length change *is* drift —
 *    someone added or removed a line.
 *  - Plain objects likewise compare only expected's keys, recursively.
 *  - Primitives compare with !== but with numeric leniency, applied ONLY
 *    when the two sides could be the ERP retyping our value: a number versus
 *    a numeric string ("4200" vs 4200), or two numbers an ERP rounding apart
 *    (currency precision: half a cent). Two STRINGS always compare strictly —
 *    "0042" vs "42" on a cert-reference field is a real edit, not retyping.
 */
export function diffOwnedFields(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): string[] {
  const drifted: string[] = [];
  for (const key of Object.keys(expected)) {
    if (!ownedValueMatches(expected[key], actual[key])) drifted.push(key);
  }
  return drifted.sort();
}

/** Deep comparison on the expected subset — see diffOwnedFields for the rules. */
function ownedValueMatches(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((element, i) => ownedValueMatches(element, actual[i]));
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return false;
    return Object.keys(expected).every((key) => ownedValueMatches(expected[key], actual[key]));
  }
  // Numeric leniency — but only where ERP retyping/rounding can occur:
  //  - number vs numeric string: the ERP typed the field Currency/Float/Data
  //    and echoed our 4200 back as "4200" (or vice versa);
  //  - number vs number: the ERP rounded a float to currency precision
  //    (33.333333… echoed as 33.33) — tolerate up to half a cent.
  // Two strings NEVER take this path: "0042" → "42" on a reference field is
  // a genuine ERP-side edit, and loose Number() equality would hide it.
  if (isNumeric(expected) && isNumeric(actual)) {
    const bothStrings = typeof expected === "string" && typeof actual === "string";
    if (!bothStrings) {
      return Math.abs(Number(expected) - Number(actual)) <= CURRENCY_EPSILON;
    }
  }
  return expected === actual;
}

/** Half a cent: the worst-case error of an ERP rounding currency to 2 dp. */
const CURRENCY_EPSILON = 0.005 + 1e-9;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A number, or a non-empty string that parses to one (Number("") is 0 — excluded). */
function isNumeric(value: unknown): boolean {
  if (typeof value === "number") return true;
  return typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value));
}

/**
 * Audit every previously-pushed document against the live ERP. Pure apart
 * from the reads: nothing is written anywhere — findings are for humans (or
 * a dashboard) to act on, with the outbound sync engine remaining the only
 * thing that ever mutates the mirror.
 *
 *  - Docs whose sync state carries no externalId are skipped (never-pushed
 *    = pending = the sync engine's business, not reconciliation's).
 *  - `toPayload` is the same doc→payload mapping the connector pushes with
 *    (e.g. toErpNextPayload), so "expected" is exactly what the ERP was given.
 *  - Sequential loop, not a fan-out: reconciliation is a background audit and
 *    has no business hammering the ERP with parallel reads.
 *  - Never throws: a misbehaving reader's throw becomes an "error" finding,
 *    matching how runSync contains a throwing connector.
 */
export async function reconcile(
  reader: ErpReader,
  docs: readonly ErpDoc[],
  state: ReadonlyMap<string, ErpSyncState>,
  toPayload: (doc: ErpDoc) => Record<string, unknown>,
): Promise<ReconcileFinding[]> {
  const findings: ReconcileFinding[] = [];

  for (const doc of docs) {
    const externalId = state.get(syncKey(doc))?.externalId;
    if (externalId === undefined) continue; // pending, not mirrored — skip

    let fetched: ErpFetchResult;
    try {
      fetched = await reader.fetchDoc(doc.kind, externalId);
    } catch (err) {
      // Readers shouldn't throw, but one bad read must not abort the audit.
      fetched = { status: "error", error: err instanceof Error ? err.message : String(err) };
    }

    const base = { kind: doc.kind, localId: doc.localId, externalId };
    switch (fetched.status) {
      case "found": {
        const driftedFields = diffOwnedFields(toPayload(doc), fetched.payload);
        findings.push(
          driftedFields.length === 0
            ? { ...base, verdict: "clean" }
            : { ...base, verdict: "drifted", driftedFields },
        );
        break;
      }
      case "missing":
        findings.push({ ...base, verdict: "missing" });
        break;
      case "error":
        findings.push({ ...base, verdict: "error", error: fetched.error });
        break;
    }
  }

  return findings;
}
