/**
 * ERP reconciliation dashboard — inbound read-back, detection only.
 *
 * The platform is the OPERATIONAL system of record; the ERP is the informed
 * FINANCIAL mirror. This page asks the one inbound question the mirror ever
 * asks: does the ERP still hold what we pushed, or has finance edited or
 * deleted mirrored documents ERP-side? Findings are verdicts, not imports —
 * the "Repair & re-push" action below resolves drift by re-asserting local
 * truth outbound, never by reading ERP edits back into the platform.
 *
 * Cost note: runErpReconciliation() executes ON RENDER — one ERP read per
 * previously-pushed document. Against a real ERPNext over the TLS-inspecting
 * proxy that is seconds of work, so it runs inside a <Suspense> boundary: the
 * page shell + intro paint immediately, a skeleton shows, then the results
 * stream in. The reads are side-effect-free, so refreshing changes nothing.
 */

import Link from "next/link";
import { Suspense } from "react";
import type { ErpDocKind, ReconcileVerdict } from "@aog/core";
import { runErpReconciliation } from "@/lib/erp";
import { repairMirror } from "./actions";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

const KIND_LABELS: Record<ErpDocKind, string> = {
  supplier: "Supplier",
  item: "Item",
  purchase_order: "Purchase order",
  purchase_receipt: "Purchase receipt",
};

/** The gate: set all three to enable the mirror. Names only — never values. */
const ERP_ENV_VARS = ["ERPNEXT_URL", "ERPNEXT_API_KEY", "ERPNEXT_API_SECRET"];

const VERDICT_BADGE: Record<ReconcileVerdict, string> = {
  clean: "badge ok",
  drifted: "badge warn",
  missing: "badge aog",
  error: "badge warn",
};

export default async function ErpReconcile() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  // Cheap (one session lookup), so the shell returns immediately; the expensive
  // ERP read-back streams in via <ReconcileResults> below.
  await requireUser();

  return (
    <>
      <p className="small">
        <Link href="/erp">← ERP mirror</Link>
      </p>
      <h2>Reconciliation — does the ERP still hold what we pushed?</h2>
      <p className="muted small" style={{ marginTop: 4 }}>
        This platform is the <em>operational</em> system of record; the ERP is the informed{" "}
        <em>financial</em> mirror. Reconciliation reads back every document we previously pushed
        and detects whether finance has edited or deleted it ERP-side — detection only, nothing is
        imported. Repair re-asserts the platform&apos;s truth outbound: drifted documents are
        re-pushed over the ERP-side edit, missing ones are re-created.
      </p>

      <Suspense fallback={<ReconcileSkeleton />}>
        <ReconcileResults />
      </Suspense>
    </>
  );
}

/** Shown while the per-document ERP read-backs are in flight. */
function ReconcileSkeleton() {
  return (
    <div className="card muted" style={{ marginTop: 14 }}>
      Reading every previously-pushed document back from the ERP…
    </div>
  );
}

/** The data-dependent half: runs the (slow) reconciliation, then renders it. */
async function ReconcileResults() {
  const { configured, findings, counts, checked, skipped } = await runErpReconciliation();

  const repairable = counts.drifted + counts.missing;
  const problems = findings.filter((f) => f.verdict !== "clean");

  if (!configured) {
    return (
      <div className="card">
        <div className="row between">
          <strong>ERP connection not configured</strong>
          <span className="badge warn">gated</span>
        </div>
        <div className="small muted" style={{ marginTop: 6, lineHeight: 1.8 }}>
          Reconciliation reads documents back from the ERP, so unlike the outbound posture on{" "}
          <Link href="/erp">the mirror dashboard</Link> there is nothing to show until
          credentials exist. Set all three in <code>.env</code> to enable:
          <br />
          {ERP_ENV_VARS.map((name) => (
            <span key={name}>
              <code>{name}</code>{" "}
            </span>
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="grid">
        <div className="stat accent">
          <div className="stat-label">Checked</div>
          <div className="stat-value">{checked}</div>
          <div className="stat-sub">
            read back from the ERP · {skipped} skipped (never pushed)
          </div>
        </div>
        <div className="stat ok">
          <div className="stat-label">Clean</div>
          <div className="stat-value">{counts.clean}</div>
          <div className="stat-sub">ERP matches our last push</div>
        </div>
        <div className={`stat ${counts.drifted > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">Drifted</div>
          <div className="stat-value">{counts.drifted}</div>
          <div className="stat-sub">edited ERP-side since our push</div>
        </div>
        <div className={`stat ${counts.missing > 0 ? "aog" : "ok"}`}>
          <div className="stat-label">Missing</div>
          <div className="stat-value">{counts.missing}</div>
          <div className="stat-sub">deleted ERP-side</div>
        </div>
        <div className={`stat ${counts.error > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">Read errors</div>
          <div className="stat-value">{counts.error}</div>
          <div className="stat-sub">could not be verified this pass</div>
        </div>
      </div>
      <p className="muted small">
        Skipped documents are in mirror scope but were never pushed (no ERP id yet) — they are
        the outbound sync&apos;s pending work, not reconciliation drift.
      </p>

      <h2>Findings</h2>
      {problems.length === 0 ? (
        <div className="card">
          <div className="row between">
            <strong>All clean</strong>
            <span className="badge ok">mirror verified</span>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            Every previously-pushed document still holds exactly what we pushed. Nothing to
            repair.
          </div>
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Document</th>
                <th>Kind</th>
                <th>ERP id</th>
                <th>Verdict</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {problems.map((f) => (
                <tr key={`${f.kind}:${f.localId}`}>
                  <td>{f.label}</td>
                  <td>{KIND_LABELS[f.kind]}</td>
                  <td>
                    <code>{f.externalId}</code>
                  </td>
                  <td>
                    <span className={VERDICT_BADGE[f.verdict]}>{f.verdict}</span>
                  </td>
                  <td className="small muted">
                    {f.verdict === "drifted"
                      ? (f.driftedFields ?? []).join(", ")
                      : f.verdict === "missing"
                        ? "no longer present in the ERP"
                        : (f.error ?? "unknown read error")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Repair</h2>
      <div className="card">
        <div className="row between">
          <div className="small muted">
            {repairable > 0
              ? `${repairable} document${repairable === 1 ? "" : "s"} to repair — ` +
                `${counts.drifted} drifted, ${counts.missing} missing.`
              : "Nothing to repair — no drifted or missing documents."}
          </div>
          <form action={repairMirror}>
            <button type="submit" disabled={repairable === 0}>
              Repair &amp; re-push
            </button>
          </form>
        </div>
        <div className="small muted" style={{ marginTop: 8 }}>
          Repair re-asserts the platform&apos;s truth outbound and never imports ERP-side
          edits: drifted documents are re-pushed over the edit, missing ones are re-created.
          Read errors are left alone — an unreachable document is not evidence of drift.
        </div>
      </div>
    </>
  );
}
