/**
 * Planning dashboard (Phase 4) — predictive stocking & inter-base transfers.
 *
 * Runs the *same* planReorders / recommendTransfers the unit tests and the CLI
 * demo use, but over LIVE data: `loadNetwork()` (apps/web/lib/network.ts)
 * projects current stock, 90-day demand history and supplier lead times out of
 * Prisma into the exact shapes these functions consume. When the database holds
 * no stock yet it transparently falls back to the reference scenario, flagged
 * by `source` — the functions themselves never change.
 */

import { planReorders, recommendTransfers, zForServiceLevel } from "@aog/core";
import { loadNetwork } from "@/lib/network";
import { requireUser } from "@/lib/auth";

export default async function PlanningDashboard() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const { positions, demand, params, baseLocations, bases, parts, source } =
    await loadNetwork();

  const baseLabel = (id: string): string => {
    const b = bases[id];
    return b ? `${id} · ${b.name}${b.rural ? " (rural)" : ""}` : id;
  };

  const suggestions = planReorders(positions, demand, params);
  const transfers = recommendTransfers(suggestions, baseLocations);

  const triggered = suggestions.filter((s) => s.reorder);

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>Predictive stocking &amp; transfers</h2>
        {source === "sample" && (
          <span className="badge" title="Database has no stock yet — showing the reference scenario">
            sample data
          </span>
        )}
      </div>
      <p className="muted small" style={{ marginTop: 4 }}>
        The cheapest dispatch is the one you never make. A stockout of a grounding part{" "}
        <em>is</em> a future AOG — so hold enough stock to cover demand over the supplier&apos;s
        lead time, and when one base is short, rebalance from another before buying new.
      </p>

      <div className="grid">
        <div className={`stat ${triggered.length > 0 ? "warn" : "ok"}`}>
          <div className="stat-label">Below reorder point</div>
          <div className="stat-value">{triggered.length}</div>
          <div className="stat-sub">
            {triggered.length > 0 ? "positions need action" : "all positions healthy"}
          </div>
        </div>
        <div className={`stat ${transfers.length > 0 ? "ok" : "accent"}`}>
          <div className="stat-label">Transfers suggested</div>
          <div className="stat-value">{transfers.length}</div>
          <div className="stat-sub">rebalance before you buy</div>
        </div>
        <div className="stat accent">
          <div className="stat-label">Positions in scope</div>
          <div className="stat-value">{suggestions.length}</div>
          <div className="stat-sub">part × base stock positions</div>
        </div>
        <div className={`stat ${source === "sample" ? "warn" : "ok"}`}>
          <div className="stat-label">Data source</div>
          <div className="stat-value">{source}</div>
          <div className="stat-sub">
            {source === "sample" ? "reference scenario — no stock in DB" : "projected from Prisma"}
          </div>
        </div>
      </div>

      <h2>Reorder worklist</h2>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Part</th>
              <th>Base</th>
              <th style={{ textAlign: "right" }}>On hand</th>
              <th style={{ textAlign: "right" }}>Reorder pt</th>
              <th style={{ textAlign: "right" }}>Order up-to</th>
              <th style={{ textAlign: "right" }}>Suggest</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {suggestions.map((s) => (
              <tr key={`${s.partNumber}@${s.baseId}`}>
                <td>
                  <strong>{s.partNumber}</strong>
                  <div className="small muted">{parts[s.partNumber]}</div>
                </td>
                <td className="small">{baseLabel(s.baseId)}</td>
                <td style={{ textAlign: "right" }}>{s.position}</td>
                <td style={{ textAlign: "right" }}>{s.reorderPoint}</td>
                <td style={{ textAlign: "right" }}>{s.orderUpTo}</td>
                <td style={{ textAlign: "right" }}>
                  {s.suggestedOrderQty > 0 ? `${s.suggestedOrderQty}×` : "—"}
                </td>
                <td>
                  <span className={`badge ${s.reorder ? "aog" : "ok"}`}>
                    {s.reorder ? "below point" : "ok"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Make the reorder point legible — show the safety-stock math, not a black box. */}
      {triggered.length > 0 && (
        <div className="grid wide">
          {triggered.map((s) => {
            const p = params.find((x) => x.partNumber === s.partNumber)!;
            const d = demand.find((x) => x.partNumber === s.partNumber && x.baseId === s.baseId)!;
            const z = zForServiceLevel(p.serviceLevel);
            return (
              <div className="card small" key={`why-${s.partNumber}@${s.baseId}`}>
                <strong>
                  Why reorder point = {s.reorderPoint} for {s.partNumber} @ {s.baseId}
                </strong>
                <div className="muted" style={{ marginTop: 6, lineHeight: 1.8 }}>
                  lead-time demand = {d.meanPerDay}/day × {p.leadTimeDays} d ={" "}
                  <strong>{s.leadTimeDemand}</strong>
                  <br />
                  safety stock = z({p.serviceLevel}) · σ {d.stdDevPerDay} · √{p.leadTimeDays} d ={" "}
                  {z.toFixed(2)} · {d.stdDevPerDay} · {Math.sqrt(p.leadTimeDays).toFixed(2)} →{" "}
                  <strong>{s.safetyStock}</strong>
                  <br />
                  reorder point = ⌈{s.leadTimeDemand} + {s.safetyStock}⌉ ={" "}
                  <strong>{s.reorderPoint}</strong> · on hand {s.position} ≤ {s.reorderPoint}: act now.
                </div>
              </div>
            );
          })}
        </div>
      )}

      <h2>Rebalance before you buy</h2>
      {transfers.length === 0 ? (
        <div className="card muted">No movable surplus anywhere — every shortfall must be purchased.</div>
      ) : (
        <div className="grid wide">
          {transfers.map((t, i) => {
            const need = suggestions.find(
              (s) => s.partNumber === t.partNumber && s.baseId === t.toBaseId,
            )!;
            const moved = transfers
              .filter((x) => x.partNumber === t.partNumber && x.toBaseId === t.toBaseId)
              .reduce((sum, x) => sum + x.quantity, 0);
            const residual = need.suggestedOrderQty - moved;
            return (
              <div className="card" key={i}>
                <div className="row between">
                  <strong>
                    {t.partNumber} · {parts[t.partNumber]}
                  </strong>
                  <span className="badge ok">transfer {t.quantity}×</span>
                </div>
                <div className="small muted" style={{ marginTop: 6 }}>
                  Move <strong>{t.quantity}×</strong> from {baseLabel(t.fromBaseId)} →{" "}
                  {baseLabel(t.toBaseId)} · {t.distanceKm} km
                  {residual > 0 && (
                    <>
                      {" "}
                      · residual <strong>{residual}×</strong> → routine PO (no aircraft down:{" "}
                      <span className="badge ok">ROUTINE</span>, not AOG)
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="muted small">
        A transfer is just a dispatch leg the Phase 1–3 router already runs; a base only gives up
        stock above its <em>own</em> order-up-to level, and deficits pull from the nearest surplus
        base first.
      </p>
    </>
  );
}
