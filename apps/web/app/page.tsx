/**
 * Operations overview — the command-center landing page. One screen of live
 * posture across every domain, each KPI tile deep-linking into its dashboard:
 * AOG events (Prisma), reorder alerts & transfers (planReorders /
 * recommendTransfers over loadNetwork(), exactly as /planning runs them),
 * spend & SLA rollups (summariseSpend / summariseSla, as /analytics), the
 * ERP financial mirror (getErpStatus()), and the live fleet & logistics maps
 * (getFleetMapPayload() for first paint; the panels poll /api/map after).
 * All server-side, all read-only.
 */

import Link from "next/link";
import { planReorders, recommendTransfers, summariseSpend, summariseSla, costPerProvider } from "@aog/core";
import { prisma } from "@/lib/db";
import { loadNetwork } from "@/lib/network";
import { ERP_DOC_KINDS, getErpStatus } from "@/lib/erp";
import { groundedFor, isUrgent, statusClass } from "@/lib/aog";
import { requireUser } from "@/lib/auth";
import { getBaseWeather, type BaseWeather } from "@/lib/weather";
import { getFleetMapPayload } from "@/lib/fleet-map";
import { FleetMap } from "@/components/maps/FleetMap";
import { LogisticsMap } from "@/components/maps/LogisticsMap";

export const dynamic = "force-dynamic";

const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export default async function Overview() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const [events, network, erp, bases, recentPos, fleetMap, weatherByBase] = await Promise.all([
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
    prisma.base.findMany({
      include: {
        aircraft: true,
        stock: { include: { part: true } },
        aogEvents: { where: { status: { notIn: ["RESOLVED", "CANCELLED"] } } },
      },
    }),
    prisma.purchaseOrder.findMany({
      orderBy: { createdAt: "desc" },
      take: 8,
      include: {
        supplier: true,
        requisition: { include: { part: true, aogEvent: true } },
      },
    }),
    getFleetMapPayload(),
    // Weather overlaps the heavy reads above instead of running after them: a
    // coords-only base query feeds per-base NWS lookups (each ~3 chained fetches
    // on a cold cache), so the dominant cold-cache tail latency runs concurrently
    // with the DB + OpenSky work. Fail-soft per base preserved; this is a
    // separate lightweight query from the rich `bases` read the cards use.
    prisma.base
      .findMany({ select: { id: true, lat: true, lng: true } })
      .then((coordsBases) =>
        Promise.all(
          coordsBases.map(
            async (b): Promise<[string, BaseWeather | null]> => [
              b.id,
              b.lat != null && b.lng != null ? await getBaseWeather(b.lat, b.lng) : null,
            ],
          ),
        ),
      )
      .then((entries) => new Map<string, BaseWeather | null>(entries)),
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
  const fleet = costPerProvider(network.deliveries);

  // Derived helpers for new panels.
  const resolved = events.filter((e) => e.status === "RESOLVED");
  const avgResolutionHours = resolved.length
    ? Math.round(
        resolved
          .filter((e) => e.resolvedAt)
          .reduce((sum, e) => sum + (e.resolvedAt!.getTime() - e.declaredAt.getTime()) / 3_600_000, 0) /
          resolved.filter((e) => e.resolvedAt).length
      )
    : null;

  const topSuppliers = Object.entries(spend.bySupplier)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const maxSupplierSpend = topSuppliers[0]?.[1] ?? 1;

  const PROVIDER_LABELS: Record<string, string> = {
    manual_courier: "Manual courier",
    hot_shot: "Hot-shot",
    dedicated_flight: "Dedicated flight",
    autonomous_ev: "Autonomous EV",
    drone: "Drone",
  };

  // ERP mirror: pending = drifted from the books, synced = hash matches.
  const erpPending = ERP_DOC_KINDS.reduce((sum, k) => sum + erp.counts[k].pending, 0);
  const erpSynced = ERP_DOC_KINDS.reduce((sum, k) => sum + erp.counts[k].synced, 0);

  // Live weather per base resolved above (overlapped with the heavy reads);
  // null when a base lacks coords or NWS is down — cards show "wx unavailable".
  const CATEGORY_TONE: Record<string, string> = {
    VFR: "ok",
    MVFR: "warn",
    IFR: "aog",
    LIFR: "aog",
  };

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
            <button className="cta">+ Declare AOG</button>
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

      {/* Predictive worklist: the cheapest dispatch is the one you never make.
          Reuses the planReorders output already computed above — no new query. */}
      {alerts.length > 0 && (
        <div className="card" style={{ marginTop: 8 }}>
          <div className="row between">
            <strong>Next likely stockouts</strong>
            <Link href="/planning" className="small">
              Full worklist →
            </Link>
          </div>
          <div className="small muted" style={{ marginTop: 2, marginBottom: 10 }}>
            Positions below reorder point — replenish before the next AOG.
          </div>
          <table>
            <thead>
              <tr>
                <th>Part</th>
                <th>Base</th>
                <th style={{ textAlign: "right" }}>On hand</th>
                <th style={{ textAlign: "right" }}>Reorder pt</th>
                <th style={{ textAlign: "right" }}>Suggest</th>
              </tr>
            </thead>
            <tbody>
              {[...alerts]
                .sort((a, b) => a.position - a.reorderPoint - (b.position - b.reorderPoint))
                .slice(0, 3)
                .map((s) => (
                  <tr key={`${s.partNumber}@${s.baseId}`}>
                    <td>
                      <strong>{s.partNumber}</strong>
                    </td>
                    <td className="small">{s.baseId}</td>
                    <td style={{ textAlign: "right" }}>{s.position}</td>
                    <td style={{ textAlign: "right" }}>{s.reorderPoint}</td>
                    <td style={{ textAlign: "right" }}>
                      {s.suggestedOrderQty > 0 ? `${s.suggestedOrderQty}×` : "—"}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}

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
                  {` · grounded ${groundedFor(e.declaredAt, e.resolvedAt)}`}
                  {e.melReference ? ` · MEL ${e.melReference}` : ""}
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {/* ── Fleet & base posture ─────────────────────────────────────────── */}
      <div className="row between" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>Base & fleet posture</h2>
      </div>
      <div className="grid wide">
        {bases.map((b) => {
          const hasAog = b.aogEvents.length > 0;
          const stockCount = b.stock.reduce((s, i) => s + i.quantity, 0);
          const partTypes = new Set(b.stock.map((i) => i.part.partNumber)).size;
          const wx = weatherByBase.get(b.id) ?? null;
          return (
            <div key={b.id} className="card">
              <div className="row between">
                <strong>{b.name}</strong>
                <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                  {wx?.category && (
                    <span
                      className={`badge ${CATEGORY_TONE[wx.category]}`}
                      title={`${wx.stationId}: ${wx.conditions} · ceiling ${wx.ceilingFt ?? "unlimited"} ft · vis ${wx.visibilitySM ?? "—"} SM`}
                    >
                      {wx.category}
                    </span>
                  )}
                  <span className={`badge ${hasAog ? "aog" : "ok"}`}>
                    {hasAog ? `${b.aogEvents.length} AOG` : "nominal"}
                  </span>
                </span>
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>
                {b.code} · {b.isRural ? "rural" : "hub"}
                {wx
                  ? ` · ${wx.conditions}${wx.tempC !== null ? `, ${wx.tempC}°C` : ""}${
                      wx.windKt !== null ? `, wind ${wx.windKt} kt` : ""
                    } (live NWS)`
                  : " · wx unavailable"}
              </div>
              <div className="row" style={{ gap: 16, marginTop: 10 }}>
                <div>
                  <div className="stat-label">Aircraft</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{b.aircraft.length}</div>
                </div>
                <div>
                  <div className="stat-label">Stock units</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{stockCount}</div>
                </div>
                <div>
                  <div className="stat-label">Part types</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{partTypes}</div>
                </div>
              </div>
              {b.aircraft.length > 0 && (
                <div className="small muted" style={{ marginTop: 8 }}>
                  {b.aircraft.map((a) => a.tailNumber).join(" · ")}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Live fleet & logistics maps ──────────────────────────────────── */}
      <div className="row between" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>Live fleet & logistics</h2>
      </div>
      <div className="grid wide">
        <FleetMap initialData={fleetMap} />
        <LogisticsMap initialData={fleetMap} />
      </div>

      {/* ── Supplier spend & recent orders ───────────────────────────────── */}
      <div className="row between" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>Supplier spend</h2>
        <Link href="/analytics" className="small">Full analytics →</Link>
      </div>
      <div className="grid wide">
        <div className="card">
          <div className="small muted" style={{ marginBottom: 12 }}>Top suppliers by settled spend</div>
          {topSuppliers.map(([name, amount]) => {
            const share = amount / maxSupplierSpend;
            return (
              <div key={name} style={{ marginBottom: 10 }}>
                <div className="row between small">
                  <span>{name}</span>
                  <span className="muted">{money(amount)}</span>
                </div>
                <div style={{ background: "rgba(255,255,255,0.1)", borderRadius: 4, height: 6, marginTop: 4 }}>
                  <div style={{ width: `${Math.round(share * 100)}%`, height: "100%", borderRadius: 4, background: "rgba(255,255,255,0.7)" }} />
                </div>
              </div>
            );
          })}
        </div>

        <div className="card">
          <div className="small muted" style={{ marginBottom: 12 }}>Spend by priority</div>
          {(["AOG", "CRITICAL", "ROUTINE"] as const).map((k) => {
            const amt = spend.byPriority[k] ?? 0;
            const share = spend.totalSpend ? amt / spend.totalSpend : 0;
            const color = k === "AOG" ? "var(--aog)" : k === "CRITICAL" ? "var(--warn)" : "var(--ok)";
            return (
              <div key={k} style={{ marginBottom: 10 }}>
                <div className="row between small">
                  <span style={{ color }}>{k}</span>
                  <span className="muted">{pct(share)} · {money(amt)}</span>
                </div>
                <div style={{ background: "rgba(255,255,255,0.1)", borderRadius: 4, height: 6, marginTop: 4 }}>
                  <div style={{ width: `${Math.round(share * 100)}%`, height: "100%", borderRadius: 4, background: color }} />
                </div>
              </div>
            );
          })}
          <div className="small muted" style={{ marginTop: 10, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 10 }}>
            {avgResolutionHours !== null
              ? `Avg resolution ${avgResolutionHours} h · ${resolved.length} events closed`
              : "No resolved events yet"}
          </div>
        </div>
      </div>

      {/* ── Provider fleet scorecard ─────────────────────────────────────── */}
      <div className="row between" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>Provider fleet scorecard</h2>
        <Link href="/analytics" className="small">Full scorecard →</Link>
      </div>
      <div className="card" style={{ padding: 0, marginBottom: 28 }}>
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th style={{ textAlign: "right" }}>Legs</th>
              <th style={{ textAlign: "right" }}>Avg cost / leg</th>
              <th style={{ textAlign: "right" }}>On-time</th>
              <th style={{ textAlign: "right" }}>Type</th>
            </tr>
          </thead>
          <tbody>
            {fleet.map((row, i) => {
              const autonomous = row.provider === "drone" || row.provider === "autonomous_ev";
              return (
                <tr key={row.provider}>
                  <td>
                    <strong>{PROVIDER_LABELS[row.provider] ?? row.provider}</strong>
                    {i === 0 && <span className="badge ok" style={{ marginLeft: 8 }}>cheapest</span>}
                  </td>
                  <td style={{ textAlign: "right" }}>{row.deliveries}</td>
                  <td style={{ textAlign: "right" }}>{money(row.avgCostPerDelivery)}</td>
                  <td style={{ textAlign: "right" }}>
                    <span style={{ color: row.onTimeRate >= 0.9 ? "var(--ok)" : "var(--warn)" }}>
                      {pct(row.onTimeRate)}
                    </span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <span className={`badge ${autonomous ? "ok" : ""}`}>
                      {autonomous ? "autonomy" : "human"}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ── Recent purchase orders ───────────────────────────────────────── */}
      <div className="row between" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>Recent purchase orders</h2>
      </div>
      <div className="card" style={{ padding: 0, marginBottom: 28 }}>
        <table>
          <thead>
            <tr>
              <th>Part</th>
              <th>Supplier</th>
              <th>Priority</th>
              <th style={{ textAlign: "right" }}>Amount</th>
              <th style={{ textAlign: "right" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {recentPos.map((po) => {
              const priority = po.requisition.aogEvent?.priority ?? "ROUTINE";
              const priorityColor = priority === "AOG" ? "var(--aog)" : priority === "CRITICAL" ? "var(--warn)" : "var(--ok)";
              return (
                <tr key={po.id}>
                  <td>
                    <strong>{po.requisition.part.partNumber}</strong>
                    <div className="small muted">{po.requisition.part.description}</div>
                  </td>
                  <td className="small">{po.supplier.name}</td>
                  <td>
                    <span className="small" style={{ color: priorityColor, fontWeight: 600 }}>{priority}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>{money(po.totalPrice)}</td>
                  <td style={{ textAlign: "right" }}>
                    <span className={`badge ${po.status === "RECEIVED" ? "ok" : po.status === "ORDERED" ? "warn" : ""}`}>
                      {po.status}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
