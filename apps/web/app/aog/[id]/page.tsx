import Link from "next/link";
import { notFound } from "next/navigation";
import {
  DEFAULT_PROVIDERS,
  rankQuotes,
  resolveEffectivity,
  route,
  type AircraftConfig,
  type DispatchRequest,
} from "@aog/core";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  advanceShipment,
  approvePo,
  dispatchVia,
  receiveGoods,
  requestQuotes,
  resolveEvent,
  selectQuote,
  stepBackEvent,
} from "@/app/actions";
import {
  CERT_LABELS,
  CERT_TYPES,
  CONDITION_CODES,
  CONDITION_LABELS,
  DISPATCH_STATUS_LABELS,
  PROVIDER_LABELS,
  QUOTE_SOURCE_LABELS,
} from "@/lib/domain";
import { ORIGIN_HUB } from "@/lib/geo";
import { groundedFor, parseCustody, slaVerdict, type CustodyEntry } from "@/lib/aog";
import { SubmitButton } from "@/components/SubmitButton";

export const dynamic = "force-dynamic";

const STEPS = [
  "Declared",
  "Quoted",
  "PO raised",
  "Approved",
  "Dispatched",
  "Delivered",
  "Received",
  "Resolved",
] as const;

/** A labelled spec value for the Part overview card. */
function Spec({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div style={{ minWidth: 92 }}>
      <div className="stat-label">{label}</div>
      <div style={{ fontWeight: 600, color: tone }}>{value}</div>
    </div>
  );
}

/**
 * Broker hand-off: deep-link a quote out to the marketplace it came from,
 * filtered to the part number. Internal stock has no external listing (we'd be
 * sourcing from our own shelves), so it returns null. The platform brokers the
 * decision; the purchase is completed on the vendor's site.
 */
function vendorSearchUrl(source: string, partNumber: string): string | null {
  const pn = encodeURIComponent(partNumber);
  switch (source) {
    case "ils_network":
      return `https://www.ilsmart.com/Customer/PartSearch.aspx?searchType=Parts&partNumber=${pn}`;
    case "partsbase":
      return `https://www.partsbase.com/search?partNumber=${pn}`;
    default:
      return null;
  }
}

export default async function AogDetail({ params }: { params: Promise<{ id: string }> }) {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  const viewer = await requireUser();
  const { id } = await params;

  const event = await prisma.aogEvent.findUnique({
    where: { id },
    include: {
      aircraft: { include: { embodiedSbs: { include: { serviceBulletin: true } } } },
      base: true,
      declaredBy: true,
      requisitions: {
        include: {
          part: { include: { stockItems: { include: { base: true } } } },
          rfqs: { orderBy: { createdAt: "desc" }, include: { quotes: { include: { supplier: true } } } },
          pos: { orderBy: { createdAt: "desc" }, include: { supplier: true, receipt: true, dispatch: true } },
        },
      },
    },
  });

  if (!event) notFound();

  const req = event.requisitions[0];
  const latestRfq = req?.rfqs[0];
  const quotes = latestRfq?.quotes ?? [];

  // Rank quotes (price/speed/reliability/condition) and surface a recommendation,
  // exactly as the logistics router does for providers. @aog/core owns the math.
  const ranked = rankQuotes(
    quotes.map((q) => ({
      id: q.id,
      unitPrice: q.unitPrice,
      leadTimeHours: q.leadTimeHours,
      reliability: q.supplier.reliability,
      condition: q.condition as "NEW" | "SV" | "OH" | "AR",
    })),
  );
  const scoreById = new Map(ranked.map((r) => [r.quote.id, r.score]));
  const recommendedId = ranked[0]?.quote.id;
  const sortedQuotes = [...quotes].sort(
    (a, b) => (scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0),
  );

  const po = req?.pos[0];
  const dispatch = po?.dispatch;
  const receipt = po?.receipt;

  const done = {
    Declared: true,
    Quoted: !!latestRfq,
    "PO raised": !!po,
    Approved: !!po && po.status !== "PENDING_APPROVAL",
    Dispatched: !!dispatch,
    Delivered: dispatch?.status === "DELIVERED",
    Received: !!receipt,
    Resolved: event.status === "RESOLVED",
  } as const;
  const currentStep = STEPS.find((s) => !done[s]);

  // Furthest-forward completed step — what "step back" (undo) will reverse.
  const lastDone = [...STEPS].reverse().find((s) => done[s]);
  const canStepBack = lastDone !== undefined && lastDone !== "Declared";

  // When the PO is approved but nothing is moving yet, ask the logistics router
  // which providers can deliver to this base — the Phase 1 dispatch decision.
  let routing: Awaited<ReturnType<typeof route>> | null = null;
  if (po && po.status === "ORDERED" && !dispatch) {
    const request: DispatchRequest = {
      origin: ORIGIN_HUB,
      destination: { lat: event.base.lat ?? ORIGIN_HUB.lat, lng: event.base.lng ?? ORIGIN_HUB.lng },
      neededBy: new Date(event.declaredAt.getTime() + 24 * 3_600_000),
      part: {
        partNumber: req.part.partNumber,
        quantity: req.quantity,
        condition: "NEW",
        weightKg: req.part.weightKg ?? undefined,
        hazmat: req.part.hazmat,
      },
    };
    routing = await route(DEFAULT_PROVIDERS, request);
  }

  const custody: CustodyEntry[] = parseCustody(dispatch?.custodyLog);
  // SLA verdict for the in-flight/delivered leg (null when no promise was made).
  const sla = dispatch ? slaVerdict(dispatch.promisedBy, dispatch.deliveredAt, dispatch.etaAt) : null;

  // Part overview: on-hand by base (excludes AR — not installable as-is).
  const partOnHand = req
    ? Array.from(
        (req.part.stockItems ?? []).reduce((m, si) => {
          if (si.condition !== "AR") m.set(si.base.code, (m.get(si.base.code) ?? 0) + si.quantity);
          return m;
        }, new Map<string, number>()),
      )
    : [];

  // Effectivity — resolve the requisitioned part against THIS airframe's config
  // (model family / MSN / embodied SBs). @aog/core owns the rules; we project.
  const acEmbodied = event.aircraft.embodiedSbs.map((e) => e.serviceBulletin.ref);
  const acConfig: AircraftConfig = {
    model: event.aircraft.type.replace(/^\S+\s+/, "").trim(), // drop the manufacturer word -> family
    msn: event.aircraft.msn,
    embodiedSbs: acEmbodied,
  };
  const effectivity = req
    ? resolveEffectivity(acConfig, {
        partNumber: req.part.partNumber,
        appliesModel: req.part.appliesModel,
        msnFrom: req.part.msnFrom,
        msnTo: req.part.msnTo,
        supersededByPn: req.part.supersededByPn,
        supersedeTriggerSb: req.part.supersedeTriggerSb,
        effectivityNote: req.part.effectivityNote,
      })
    : null;

  return (
    <>
      <p className="small">
        <Link href="/aog">← AOG events</Link>
      </p>

      <div className="row between">
        <h2 style={{ margin: 0 }}>
          {event.aircraft.tailNumber} · {event.aircraft.type}
        </h2>
        <span
          className={`badge ${event.status === "RESOLVED" ? "ok" : "aog"}${
            event.status === "OPEN" || event.status === "SOURCING" ? " pulse" : ""
          }`}
        >
          {event.status}
        </span>
      </div>

      <div className="grid">
        <div className={`stat ${event.priority === "AOG" ? "aog" : "warn"}`}>
          <div className="stat-label">Priority</div>
          <div className="stat-value">{event.priority}</div>
          <div className="stat-sub">
            {event.melReference ? `MEL ${event.melReference}` : "no MEL reference"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Base</div>
          <div className="stat-value" style={{ fontSize: 20 }}>
            {event.base.name}
          </div>
          {event.base.isRural && <div className="stat-sub">rural last-mile</div>}
        </div>
        {req && (
          <div className="stat accent">
            <div className="stat-label">Required part</div>
            <div className="stat-value" style={{ fontSize: 20 }}>
              {req.part.partNumber}
            </div>
            <div className="stat-sub">{req.quantity}× needed</div>
          </div>
        )}
        <div className="stat">
          <div className="stat-label">Declared</div>
          <div className="stat-value" style={{ fontSize: 20 }}>
            {event.declaredAt.toLocaleTimeString()}
          </div>
          <div className="stat-sub">
            {event.declaredAt.toLocaleDateString()} · by {event.declaredBy.name}
          </div>
        </div>
        <div className={`stat ${event.status === "RESOLVED" ? "ok" : "aog"}`}>
          <div className="stat-label">{event.status === "RESOLVED" ? "Was grounded" : "Grounded for"}</div>
          <div className="stat-value" style={{ fontSize: 20 }}>
            {groundedFor(event.declaredAt, event.resolvedAt)}
          </div>
          <div className="stat-sub">
            {event.status === "RESOLVED" ? "until resolved" : "and counting"}
          </div>
        </div>
      </div>

      <div className="steps">
        {STEPS.map((s) => (
          <span key={s} className={`step ${done[s] ? "done" : s === currentStep ? "current" : ""}`}>
            {done[s] ? "✓ " : ""}
            {s}
          </span>
        ))}
      </div>

      {/* Undo the furthest-forward step — click repeatedly to walk the chain back. */}
      {canStepBack && (
        <form action={stepBackEvent} style={{ marginTop: 6 }}>
          <input type="hidden" name="eventId" value={event.id} />
          <SubmitButton className="secondary" pendingLabel="Reverting…">
            ↩ Step back (undo: {lastDone})
          </SubmitButton>
        </form>
      )}

      {req && (
        <div className="card">
          <strong>Requisition</strong>
          <div className="small muted" style={{ marginTop: 4 }}>
            {req.quantity}× {req.part.partNumber} — {req.part.description}
            {req.part.serialized ? " · serialized" : ""} · status {req.status}
          </div>
        </div>
      )}

      {/* Part overview — the part in context before sourcing (after declare). */}
      {req && (
        <div className="card">
          <div className="row between">
            <strong>Part overview</strong>
            <span className="small muted">{req.part.ataChapter ?? "ATA —"}</span>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            {req.part.partNumber} · {req.part.description} · {req.part.manufacturer}
          </div>

          {/* Effectivity — does this PN apply to THIS airframe (model / MSN / SBs)?
              Config-aware: a conditional supersession only fires where its SB is
              embodied, so the warning is right for this specific tail. */}
          {effectivity && (
            <div
              className="small"
              style={{
                marginTop: 10,
                padding: "8px 12px",
                borderRadius: 8,
                border: `1px solid ${effectivity.applies ? "var(--border)" : "var(--warn)"}`,
                color: effectivity.applies ? undefined : "var(--warn)",
              }}
            >
              <div>
                <strong>{effectivity.applies ? "✓ Effective" : "⚠ Not applicable"}</strong> for{" "}
                {event.aircraft.tailNumber}
                {event.aircraft.msn != null ? ` · MSN ${event.aircraft.msn}` : " · MSN unknown"}
                {event.aircraft.model ? ` · ${event.aircraft.model}` : ""}
                {acEmbodied.length > 0 ? ` · ${acEmbodied.join(", ")} embodied` : ""}
                {!effectivity.applies && effectivity.applicablePn !== effectivity.requestedPn && (
                  <>
                    {" "}
                    — order <strong>{effectivity.applicablePn}</strong> for this airframe
                    (requisition not auto-changed)
                  </>
                )}
                {!effectivity.applies && effectivity.applicablePn === effectivity.requestedPn && (
                  <> — verify against the IPC (no superseding PN on file for this airframe)</>
                )}
              </div>
              <div style={{ marginTop: 4, opacity: 0.85 }}>{effectivity.reasons.join(" ")}</div>
            </div>
          )}

          <div className="row" style={{ gap: 18, marginTop: 12, flexWrap: "wrap" }}>
            <Spec label="Weight" value={req.part.weightKg != null ? `${req.part.weightKg} kg` : "—"} />
            <Spec
              label="Hazmat"
              value={
                req.part.hazmat
                  ? `⚠ ${[req.part.hazmatClass, req.part.unNumber].filter(Boolean).join(" · ") || "Yes"}`
                  : "No"
              }
              tone={req.part.hazmat ? "var(--aog)" : undefined}
            />
            <Spec
              label="Shelf life"
              value={req.part.shelfLifeDays != null ? `${req.part.shelfLifeDays} d` : "—"}
            />
            <Spec
              label="Life limit"
              value={
                [
                  req.part.lifeLimitHours != null
                    ? `${req.part.lifeLimitHours.toLocaleString()} FH`
                    : null,
                  req.part.lifeLimitCycles != null
                    ? `${req.part.lifeLimitCycles.toLocaleString()} cyc`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" / ") || "—"
              }
            />
            <Spec label="Dimensions" value={req.part.dimensions ?? "—"} />
            <Spec label="Material" value={req.part.material ?? "—"} />
          </div>

          {(req.part.nhaPn || req.part.nhaName) && (
            <div className="small muted" style={{ marginTop: 12 }}>
              Next-higher assembly: {req.part.nhaName ?? ""}
              {req.part.nhaPn ? ` (${req.part.nhaPn})` : ""} — a single part swap may not return the
              aircraft to service; the NHA frames the work scope.
            </div>
          )}

          <div className="small muted" style={{ marginTop: 6 }}>
            On hand:{" "}
            {partOnHand.length
              ? partOnHand.map(([code, q]) => `${q} @ ${code}`).join(" · ")
              : "none in network — must be sourced"}
          </div>
        </div>
      )}

      {/* Step: request quotes */}
      {!latestRfq && (
        <div className="card">
          <strong>Next: source the part</strong>
          <p className="small muted">Broadcast an RFQ to suppliers and collect quotes.</p>
          <form action={requestQuotes}>
            <input type="hidden" name="requisitionId" value={req.id} />
            <input type="hidden" name="eventId" value={event.id} />
            <button type="submit">Request quotes</button>
          </form>
        </div>
      )}

      {/* Quotes table + selection */}
      {quotes.length > 0 && (
        <div className="card">
          <strong>Quotes</strong>
          <p className="small muted" style={{ marginTop: 4 }}>
            Sourced from internal suppliers and external AOG parts networks. Ranked by price,
            speed, reliability and condition; the top quote is recommended.
          </p>
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Source</th>
                <th>Condition</th>
                <th>Cert</th>
                <th>Lead</th>
                <th>Unit price</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sortedQuotes.map((q) => {
                const chosen = po?.supplierId === q.supplierId;
                const recommended = q.id === recommendedId;
                const vendorUrl = req ? vendorSearchUrl(q.source, req.part.partNumber) : null;
                return (
                  <tr key={q.id}>
                    <td>
                      {q.supplier.name} <span className="muted small">({q.supplier.kind})</span>
                      {recommended && (
                        <>
                          {" "}
                          <span className="badge ok">recommended</span>
                        </>
                      )}
                    </td>
                    <td className="small muted">
                      {QUOTE_SOURCE_LABELS[q.source] ?? q.source}
                      {vendorUrl && (
                        <>
                          {" · "}
                          <a href={vendorUrl} target="_blank" rel="noopener noreferrer">
                            view ↗
                          </a>
                        </>
                      )}
                    </td>
                    <td>{CONDITION_LABELS[q.condition as keyof typeof CONDITION_LABELS] ?? q.condition}</td>
                    <td>{q.certOffered ? CERT_LABELS[q.certOffered as keyof typeof CERT_LABELS] : "—"}</td>
                    <td>{q.leadTimeHours}h</td>
                    <td>${q.unitPrice.toLocaleString()}</td>
                    <td>
                      {chosen ? (
                        <span className="badge ok">selected</span>
                      ) : !po ? (
                        <form action={selectQuote}>
                          <input type="hidden" name="quoteId" value={q.id} />
                          <input type="hidden" name="eventId" value={event.id} />
                          <SubmitButton className="secondary" pendingLabel="Selecting…">
                            Select
                          </SubmitButton>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* PO + approval */}
      {po && (
        <div className="card">
          <div className="row between">
            <strong>Purchase order</strong>
            <span className="badge warn">{po.status}</span>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            {po.supplier.name} · total ${po.totalPrice.toLocaleString()}
            {po.approvedById ? " · approved" : ""}
          </div>

          {po.status === "PENDING_APPROVAL" &&
            (["APPROVER", "ADMIN"].includes(viewer.role) ? (
              <form action={approvePo} style={{ marginTop: 12 }}>
                <input type="hidden" name="poId" value={po.id} />
                <input type="hidden" name="eventId" value={event.id} />
                <SubmitButton pendingLabel="Approving…">Approve PO</SubmitButton>
              </form>
            ) : (
              // Don't dangle a button that always errors: approvePo enforces
              // requireRole, so for a non-approver we show the reason instead.
              <p className="small muted" style={{ marginTop: 12 }}>
                Awaiting an approver — separation of duties means procurement can&apos;t
                approve its own PO. Sign in as an APPROVER (e.g. approver@hems.example)
                to authorize.
              </p>
            ))}
        </div>
      )}

      {/* Step: dispatch — the logistics router offers providers (Phase 1) */}
      {routing && (
        <div className="card">
          <strong>Next: dispatch the part</strong>
          <p className="small muted">
            Logistics router quotes every provider; the recommended one is the soonest feasible ETA.
            Autonomous options appear but are gated until Phase 3.
          </p>
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Provider</th>
                <th>ETA</th>
                <th>Cost</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {routing.quotes
                .slice()
                .sort((a, b) => Number(b.feasible) - Number(a.feasible))
                .map((q) => {
                  const isBest = routing!.best?.providerId === q.providerId;
                  return (
                    <tr key={q.providerId} style={{ opacity: q.feasible ? 1 : 0.55 }}>
                      <td>
                        {PROVIDER_LABELS[q.kind.toUpperCase()] ?? q.kind}{" "}
                        {isBest && <span className="badge ok">recommended</span>}
                      </td>
                      <td>{q.estimatedArrival ? q.estimatedArrival.toLocaleString() : "—"}</td>
                      <td>{q.costEstimate ? `$${q.costEstimate.toLocaleString()}` : "—"}</td>
                      <td>
                        {q.feasible ? (
                          <form action={dispatchVia}>
                            <input type="hidden" name="poId" value={po!.id} />
                            <input type="hidden" name="eventId" value={event.id} />
                            <input type="hidden" name="providerKind" value={q.kind} />
                            <SubmitButton
                              className={isBest ? "" : "secondary"}
                              pendingLabel="Dispatching…"
                            >
                              Dispatch
                            </SubmitButton>
                          </form>
                        ) : (
                          <span className="small muted">{q.reason}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      )}

      {/* Dispatch tracking + chain of custody */}
      {dispatch && (
        <div className="card">
          <div className="row between">
            <strong>Shipment · {PROVIDER_LABELS[dispatch.providerKind] ?? dispatch.providerKind}</strong>
            <span className={`badge ${dispatch.status === "DELIVERED" ? "ok" : "warn"}`}>
              {DISPATCH_STATUS_LABELS[dispatch.status] ?? dispatch.status}
            </span>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Ref {dispatch.providerRef}
            {dispatch.etaAt ? ` · ETA ${dispatch.etaAt.toLocaleString()}` : ""}
          </div>
          {sla && (
            <div className="small" style={{ marginTop: 6 }}>
              SLA <span className={`badge ${sla.tone}`}>{sla.label}</span>{" "}
              <span className="muted">{sla.detail}</span>
            </div>
          )}

          <div style={{ marginTop: 10 }}>
            <div className="small muted">Chain of custody</div>
            <ul className="small" style={{ margin: "6px 0", paddingLeft: 18 }}>
              {custody.map((c, i) => (
                <li key={i}>
                  <strong>{c.holder}</strong>
                  {c.note ? ` — ${c.note}` : ""}{" "}
                  <span className="muted">{new Date(c.at).toLocaleTimeString()}</span>
                </li>
              ))}
            </ul>
          </div>

          {dispatch.status !== "DELIVERED" && (
            <form action={advanceShipment}>
              <input type="hidden" name="dispatchId" value={dispatch.id} />
              <input type="hidden" name="eventId" value={event.id} />
              <SubmitButton className="secondary" pendingLabel="Advancing…">
                Advance shipment
              </SubmitButton>
            </form>
          )}
        </div>
      )}

      {/* Receiving with mandatory cert capture — only once delivered */}
      {dispatch?.status === "DELIVERED" && !receipt && (
        <div className="card">
          <strong>Next: receive part</strong>
          <p className="small muted">
            Capture the airworthiness certificate — an uncertified part is not installable.
          </p>
          <form action={receiveGoods}>
            <input type="hidden" name="poId" value={po!.id} />
            <input type="hidden" name="eventId" value={event.id} />
            <div className="row">
              <div style={{ flex: 1 }}>
                <label htmlFor="condition">Condition</label>
                <select id="condition" name="condition" defaultValue="NEW">
                  {CONDITION_CODES.map((c) => (
                    <option key={c} value={c}>
                      {CONDITION_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ flex: 1 }}>
                <label htmlFor="certType">Certificate</label>
                <select id="certType" name="certType" defaultValue="FAA_8130_3" required>
                  {CERT_TYPES.map((c) => (
                    <option key={c} value={c}>
                      {CERT_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label htmlFor="certRef">Certificate reference</label>
            <input id="certRef" name="certRef" placeholder="e.g. 8130-3 #AB12345" required />
            <div style={{ marginTop: 12 }}>
              <SubmitButton pendingLabel="Receiving…">Receive &amp; certify</SubmitButton>
            </div>
          </form>
        </div>
      )}

      {/* Receipt summary */}
      {receipt && (
        <div className="card">
          <strong>Goods receipt</strong>
          <div className="small muted" style={{ marginTop: 4 }}>
            {CONDITION_LABELS[receipt.condition as keyof typeof CONDITION_LABELS] ?? receipt.condition} ·{" "}
            {CERT_LABELS[receipt.certType as keyof typeof CERT_LABELS] ?? receipt.certType} · ref {receipt.certRef}
          </div>
        </div>
      )}

      {/* Resolve */}
      {receipt && event.status !== "RESOLVED" && (
        <div className="card">
          <strong>Next: confirm install</strong>
          <p className="small muted">Part is on-site and certified. Close out the AOG event.</p>
          <form action={resolveEvent}>
            <input type="hidden" name="eventId" value={event.id} />
            <SubmitButton pendingLabel="Resolving…">Confirm install &amp; resolve</SubmitButton>
          </form>
        </div>
      )}

      {event.status === "RESOLVED" && (
        <div className="card">
          <span className="badge ok">Aircraft returned to service</span>
          <div className="small muted" style={{ marginTop: 6 }}>
            Resolved {event.resolvedAt?.toLocaleString()}
          </div>
        </div>
      )}
    </>
  );
}
