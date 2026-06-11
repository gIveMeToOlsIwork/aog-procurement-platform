/**
 * ERP mirror dashboard (Phase 4, final bullet) — sync posture & manual trigger.
 *
 * This platform stays the OPERATIONAL system (AOG events, sourcing, dispatch);
 * the adopted ERP (ERPNext) is the FINANCIAL system of record. The mirror is
 * outbound-only and idempotent: `getErpStatus()` (apps/web/lib/erp.ts) plans
 * the current Prisma projection against persisted `ErpSyncRecord` hashes, so
 * "pending" literally means "the books have drifted from operations". Like the
 * Phase-3 autonomy providers, the integration is gated behind env config and
 * the page degrades gracefully when unconfigured.
 */

import Link from "next/link";
import type { ErpDocKind } from "@aog/core";
import { ERP_DOC_KINDS, getErpStatus } from "@/lib/erp";
import { syncToErp } from "./actions";
import { requireUser } from "@/lib/auth";

const KIND_LABELS: Record<ErpDocKind, string> = {
  supplier: "Suppliers",
  item: "Items",
  purchase_order: "Purchase orders",
  purchase_receipt: "Purchase receipts",
};

/** The gate: set all three to enable the mirror. Names only — never values. */
const ERP_ENV_VARS = ["ERPNEXT_URL", "ERPNEXT_API_KEY", "ERPNEXT_API_SECRET"];

export default async function ErpDashboard() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const { configured, counts, failures, lastSyncedAt, total } = await getErpStatus();

  const pending = ERP_DOC_KINDS.reduce((sum, k) => sum + counts[k].pending, 0);
  const synced = ERP_DOC_KINDS.reduce((sum, k) => sum + counts[k].synced, 0);

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>ERP financial mirror</h2>
        <span className="row" style={{ gap: 8 }}>
          {configured ? (
            // "configured", not "connected" — env vars are set; reachability
            // is only ever proven by an actual sync.
            <span className="badge ok">ERPNext configured</span>
          ) : (
            <span className="badge" title="Set the ERPNEXT_* env vars to enable outbound sync">
              not configured
            </span>
          )}
          <span className={`badge ${pending > 0 ? "warn" : "ok"}`}>{pending} pending</span>
          {failures.length > 0 && <span className="badge aog pulse">{failures.length} failed</span>}
        </span>
      </div>
      <p className="muted small" style={{ marginTop: 4 }}>
        This platform stays the <em>operational</em> system — AOG events, sourcing, dispatch live
        here. The adopted ERP (ERPNext) is the <em>financial</em> system of record, kept current by
        an outbound, idempotent push: each supplier, item, purchase order and receipt is hashed, and
        only documents whose content drifted since the last successful push go over the wire.
      </p>

      <div className="grid">
        <div className="stat accent">
          <div className="stat-label">Documents in scope</div>
          <div className="stat-value">{total}</div>
          <div className="stat-sub">suppliers, items, POs, receipts</div>
        </div>
        <div className="stat ok">
          <div className="stat-label">Synced</div>
          <div className="stat-value">{synced}</div>
          <div className="stat-sub">hash matches last push</div>
        </div>
        <div className={`stat ${pending > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">Pending</div>
          <div className="stat-value">{pending}</div>
          <div className="stat-sub">new or drifted since last push</div>
        </div>
        <div className={`stat ${failures.length > 0 ? "aog" : "ok"}`}>
          <div className="stat-label">Failed</div>
          <div className="stat-value">{failures.length}</div>
          <div className="stat-sub">
            {failures.length > 0 ? "retried on next sync" : "no push failures"}
          </div>
        </div>
      </div>

      {!configured && (
        <div className="card">
          <div className="row between">
            <strong>ERP connection not configured</strong>
            <span className="badge warn">gated</span>
          </div>
          <div className="small muted" style={{ marginTop: 6, lineHeight: 1.8 }}>
            Like the Phase-3 autonomy providers, the ERP mirror stays dormant until credentials are
            supplied — no env vars, no outbound calls. Set all three in <code>.env</code> to enable:
            <br />
            {ERP_ENV_VARS.map((name) => (
              <span key={name}>
                <code>{name}</code>{" "}
              </span>
            ))}
            <br />
            Until then the table below still shows what <em>would</em> sync, so drift is visible
            before the connection exists.
          </div>
        </div>
      )}

      <h2>Mirror posture — {total} documents in scope</h2>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Entity</th>
              <th style={{ textAlign: "right" }}>Synced</th>
              <th style={{ textAlign: "right" }}>Pending</th>
              <th style={{ textAlign: "right" }}>Failed</th>
            </tr>
          </thead>
          <tbody>
            {ERP_DOC_KINDS.map((kind) => {
              const c = counts[kind];
              return (
                <tr key={kind}>
                  <td>{KIND_LABELS[kind]}</td>
                  <td style={{ textAlign: "right", color: "var(--ok)" }}>{c.synced}</td>
                  <td style={{ textAlign: "right", color: c.pending > 0 ? "var(--warn)" : undefined }}>
                    {c.pending}
                  </td>
                  <td style={{ textAlign: "right", color: c.failed > 0 ? "var(--aog)" : undefined }}>
                    {c.failed}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Synced = content hash matches the last successful push. Pending = new or drifted since then
        (drafts and cancelled POs are out of scope — they are not financial facts). Failed entities
        stay pending too, so the next sync retries them.
      </p>

      {failures.length > 0 && (
        <>
          <h2>Push failures</h2>
          {failures.map((f) => (
            <div className="card" key={`${f.kind}:${f.localId}`}>
              <div className="row between">
                <strong>
                  {KIND_LABELS[f.kind]} · {f.label}
                </strong>
                <span className="badge aog">failed</span>
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>
                {f.error}
              </div>
            </div>
          ))}
        </>
      )}

      <h2>Sync</h2>
      <div className="card">
        <div className="row between">
          <div className="small muted">
            {lastSyncedAt
              ? `Last successful push: ${lastSyncedAt.toLocaleString("en-US")}`
              : "Nothing has been pushed to the ERP yet."}
            <br />
            {synced} synced · {pending} pending · idempotent — re-running pushes only drifted
            documents.
          </div>
          <form action={syncToErp}>
            <button type="submit" disabled={!configured}>
              Sync now
            </button>
          </form>
        </div>
        <div className="small" style={{ marginTop: 8 }}>
          <Link href="/erp/reconcile">Reconcile against the ERP →</Link>{" "}
          <span className="muted">read back what we pushed and detect ERP-side edits.</span>
        </div>
        {!configured && (
          <div className="small muted" style={{ marginTop: 8 }}>
            Sync is disabled until the ERPNext credentials above are configured.
          </div>
        )}
      </div>
    </>
  );
}
