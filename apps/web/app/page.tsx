/**
 * Operations overview — the command-center landing page. One screen of live
 * posture across every domain, each KPI tile deep-linking into its dashboard:
 * AOG events (Prisma), reorder alerts & transfers (planReorders /
 * recommendTransfers over loadNetwork(), exactly as /planning runs them),
 * spend & SLA rollups (summariseSpend / summariseSla, as /analytics), and the
 * ERP financial mirror (getErpStatus()). All server-side, all read-only.
 */

import Link from "next/link";
import { planReorders, recommendTransfers, summariseSpend, summariseSla } from "@aog/core";
import { prisma } from "@/lib/db";
import { loadNetwork } from "@/lib/network";
import { ERP_DOC_KINDS, getErpStatus } from "@/lib/erp";
import { isUrgent, statusClass } from "@/lib/aog";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export default async function Overview() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const [events, network, erp] = await Promise.all([
    prisma.aogEvent.findMany({
      orderBy: { declaredAt: "desc" },
      include: {
        aircraft: true,
        base: true,
        requisitions: { include: { part: true } },
      },
    }),
    loadNetwork(),
    getErpStatus(),
  ]);

  // Active AOG posture straight from the operational tables.
  const active = events.filter((e) => e.status !== "RESOLVED" && e.status !== "CANCELLED");
  const affectedBases = new Set(active.map((e) => e.base.id)).size;

  // Planning: the same calls /planning makes, over the one loadNetwork() above.
  const suggestions = planReorders(network.positions, network.demand, network.params);
  const alerts = suggestions.filter((s) => s.reorder);
  const transfers = recommendTransfers(suggestions, network.baseLocations);

  // Analytics: the same rollups /analytics renders.
  const spend = summariseSpend(network.spend);
  const sla = summariseSla(network.deliveries);

  // ERP mirror: pending = drifted from the books, synced = hash matches.
  const erpPending = ERP_DOC_KINDS.reduce((sum, k) => sum + erp.counts[k].pending, 0);
  const erpSynced = ERP_DOC_KINDS.reduce((sum, k) => sum + erp.counts[k].synced, 0);

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>Operations overview</h2>
        <span className="row" style={{ gap: 8 }}>
          {network.source === "sample" && (
            // Same honesty badge as /planning and /analytics: stocking, SLA and
            // spend tiles below come from the reference scenario, not the DB.
            <span className="badge" title="Database has no stock yet — showing the reference scenario">
              sample data
            </span>
          )}
          <Link href="/aog/new">
            <button>+ Declare AOG</button>
          </Link>
        </span>
      </div>
      <p className="muted small" style={{ marginTop: 4 }}>
        AOG-first procurement &amp; logistics — live posture across events, stocking, fleet
        economics and the ERP financial mirror.
      </p>

      <div className="grid">
        <Link href="/aog" className={`stat ${active.length > 0 ? "aog" : "ok"}`}>
          <div className="stat-label">Active AOG</div>
          <div className="stat-value">{active.length}</div>
          <div className="stat-sub">
            {active.length > 0
              ? `across ${affectedBases} base${affectedBases === 1 ? "" : "s"}`
              : "all aircraft flying"}
          </div>
        </Link>

        <Link href="/planning" className={`stat ${alerts.length > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">Reorder alerts</div>
          <div className="stat-value">{alerts.length}</div>
          <div className="stat-sub">
            {alerts.length > 0 ? "positions below reorder point" : "all positions covered"}
          </div>
        </Link>

        <Link href="/planning" className="stat accent">
          <div className="stat-label">Transfers</div>
          <div className="stat-value">{transfers.length}</div>
          <div className="stat-sub">
            {transfers.length > 0 ? "rebalance before you buy" : "no movable surplus"}
          </div>
        </Link>

        <Link
          href="/analytics"
          className={`stat ${sla.delivered > 0 && sla.onTimeRate < 0.9 ? "warn" : "ok"}`}
        >
          <div className="stat-label">On-time delivery</div>
          <div className="stat-value">{sla.delivered > 0 ? pct(sla.onTimeRate) : "—"}</div>
          <div className="stat-sub">
            {sla.delivered > 0
              ? `${sla.delivered}/${sla.total} legs · ${sla.breaches} breach(es)`
              : "no delivered legs yet"}
          </div>
        </Link>

        <Link href="/analytics" className="stat accent">
          <div className="stat-label">Total spend</div>
          <div className="stat-value">{spend.orderCount > 0 ? money(spend.totalSpend) : "—"}</div>
          <div className="stat-sub">
            {spend.orderCount > 0
              ? `AOG premium ${pct(spend.aogSpendShare)} of ${spend.orderCount} lines`
              : "no settled purchase orders"}
          </div>
        </Link>

        <Link href="/erp" className={`stat ${erpPending > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">ERP mirror</div>
          <div className="stat-value">{erpPending}</div>
          <div className="stat-sub">
            pending · {erpSynced} synced · {erp.configured ? "configured" : "gated"}
          </div>
        </Link>
      </div>

      <div className="row between">
        <h2 style={{ margin: 0 }}>Active AOG events</h2>
        <Link href="/aog" className="small">
          All AOG events →
        </Link>
      </div>

      {active.length === 0 ? (
        <div className="card muted" style={{ marginTop: 14 }}>
          No active AOG events. Declare one to start the flow.
        </div>
      ) : (
        <div className="grid wide">
          {active.slice(0, 4).map((e) => {
            const req = e.requisitions[0];
            return (
              <Link key={e.id} href={`/aog/${e.id}`} className="card">
                <div className="row between">
                  <strong>
                    {e.aircraft.tailNumber} · {e.aircraft.type}
                  </strong>
                  <span className={`badge ${statusClass(e.status)}${isUrgent(e.status) ? " pulse" : ""}`}>
                    {e.status}
                  </span>
                </div>
                <div className="small muted" style={{ marginTop: 6 }}>
                  {e.base.name}
                  {e.base.isRural ? " (rural)" : ""}
                  {req ? ` · needs ${req.quantity}× ${req.part.partNumber}` : ""}
                  {e.melReference ? ` · MEL ${e.melReference}` : ""}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
