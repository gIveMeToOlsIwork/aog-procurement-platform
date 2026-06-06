/**
 * Analytics dashboard (Phase 4) — spend, SLA, and cost-per-delivery by provider.
 *
 * Read-only rollups via @aog/core's summariseSpend / summariseSla /
 * costPerProvider, run over LIVE data: `loadNetwork()` (apps/web/lib/network.ts)
 * projects settled POs, AOG events and dispatch legs out of Prisma into the flat
 * fact records these functions roll up. Falls back to the reference scenario
 * (flagged by `source`) when the database has no stock yet.
 */

import { summariseSpend, summariseSla, costPerProvider } from "@aog/core";
import { loadNetwork } from "@/lib/network";

const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

const PROVIDER_LABELS: Record<string, string> = {
  manual_courier: "Manual courier",
  hot_shot: "Hot-shot driver",
  dedicated_flight: "Dedicated flight",
  autonomous_ev: "Autonomous EV",
  drone: "Drone",
};

const PRIORITY_TONE: Record<string, string> = { AOG: "var(--aog)", CRITICAL: "var(--warn)", ROUTINE: "var(--accent)" };

export default async function AnalyticsDashboard() {
  const { spend: spendRecords, deliveries, source } = await loadNetwork();
  const spend = summariseSpend(spendRecords);
  const sla = summariseSla(deliveries);
  const fleet = costPerProvider(deliveries);

  const priorities: Array<"AOG" | "CRITICAL" | "ROUTINE"> = ["AOG", "CRITICAL", "ROUTINE"];
  const suppliers = Object.entries(spend.bySupplier).sort((a, b) => b[1] - a[1]);

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>Spend, SLA &amp; fleet economics</h2>
        <span className="row" style={{ gap: 8 }}>
          {source === "sample" && (
            <span className="badge" title="Database has no stock yet — showing the reference scenario">
              sample data
            </span>
          )}
          <span className="badge aog">AOG premium {pct(spend.aogSpendShare)}</span>
        </span>
      </div>
      <p className="muted small" style={{ marginTop: 4 }}>
        Once logistics runs company-wide the questions turn managerial: where does spend
        concentrate, are we hitting SLAs, and which provider is genuinely cheapest per leg?
      </p>

      <h2>Spend by priority — {money(spend.totalSpend)} over {spend.orderCount} lines</h2>
      <div className="card">
        {priorities.map((k) => {
          const share = spend.totalSpend ? spend.byPriority[k] / spend.totalSpend : 0;
          return (
            <div key={k} style={{ marginBottom: 10 }}>
              <div className="row between small">
                <span>{k}</span>
                <span className="muted">
                  {pct(share)} · {money(spend.byPriority[k])}
                </span>
              </div>
              <div style={{ background: "var(--panel-2)", borderRadius: 6, height: 10, marginTop: 4 }}>
                <div
                  style={{
                    width: `${Math.round(share * 100)}%`,
                    height: "100%",
                    borderRadius: 6,
                    background: PRIORITY_TONE[k],
                  }}
                />
              </div>
            </div>
          );
        })}
        <div className="small muted" style={{ marginTop: 8 }}>
          The AOG-premium share is the headline number predictive stocking exists to shrink:
          every grounding converted to planned restock moves spend out of that top bar.
        </div>
      </div>

      <h2>Spend by supplier</h2>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Supplier</th>
              <th style={{ textAlign: "right" }}>Spend</th>
              <th style={{ textAlign: "right" }}>Share</th>
            </tr>
          </thead>
          <tbody>
            {suppliers.map(([name, amount]) => (
              <tr key={name}>
                <td>{name}</td>
                <td style={{ textAlign: "right" }}>{money(amount)}</td>
                <td style={{ textAlign: "right" }} className="muted">
                  {pct(spend.totalSpend ? amount / spend.totalSpend : 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>SLA performance</h2>
      <div className="row" style={{ gap: 12 }}>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted small">On-time rate</div>
          <div style={{ fontSize: 26, fontWeight: 700, color: sla.onTimeRate >= 0.9 ? "var(--ok)" : "var(--warn)" }}>
            {pct(sla.onTimeRate)}
          </div>
          <div className="small muted">{sla.breaches} breach(es)</div>
        </div>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted small">Mean resolution (all legs)</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>{sla.avgResolutionHours} h</div>
          <div className="small muted">declared → delivered</div>
        </div>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted small">Legs delivered</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>
            {sla.delivered}/{sla.total}
          </div>
          <div className="small muted">timing over delivered only</div>
        </div>
      </div>

      <h2>Cost per delivered leg — the autonomy-crossover scoreboard</h2>
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th style={{ textAlign: "right" }}>Legs</th>
              <th style={{ textAlign: "right" }}>Avg / leg</th>
              <th style={{ textAlign: "right" }}>On-time</th>
            </tr>
          </thead>
          <tbody>
            {fleet.map((row, i) => {
              const autonomous = row.provider === "drone" || row.provider === "autonomous_ev";
              return (
                <tr key={row.provider}>
                  <td>
                    {PROVIDER_LABELS[row.provider] ?? row.provider}{" "}
                    {autonomous && <span className="badge ok">autonomy</span>}
                    {i === 0 && <span className="badge warn">cheapest</span>}
                  </td>
                  <td style={{ textAlign: "right" }}>{row.deliveries}</td>
                  <td style={{ textAlign: "right" }}>{money(row.avgCostPerDelivery)}</td>
                  <td style={{ textAlign: "right" }} className="muted">
                    {pct(row.onTimeRate)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        Autonomy already undercuts every human-driven mode per leg — but the drone&apos;s lower
        on-time rate is the honest caveat: cheapest is a <em>default</em>, not a mandate. The
        dispatch router still picks the right provider per request, keeping faster (pricier) modes
        for the hardest deadlines.
      </p>
    </>
  );
}
