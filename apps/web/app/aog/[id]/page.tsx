import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { approvePo, receiveGoods, requestQuotes, resolveEvent, selectQuote } from "@/app/actions";
import { CERT_LABELS, CERT_TYPES, CONDITION_CODES, CONDITION_LABELS } from "@/lib/domain";

export const dynamic = "force-dynamic";

const STEPS = ["Declared", "Quoted", "PO raised", "Approved", "Received", "Resolved"] as const;

export default async function AogDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const event = await prisma.aogEvent.findUnique({
    where: { id },
    include: {
      aircraft: true,
      base: true,
      declaredBy: true,
      requisitions: {
        include: {
          part: true,
          rfqs: { orderBy: { createdAt: "desc" }, include: { quotes: { include: { supplier: true } } } },
          pos: { orderBy: { createdAt: "desc" }, include: { supplier: true, receipt: true } },
        },
      },
    },
  });

  if (!event) notFound();

  const req = event.requisitions[0];
  const latestRfq = req?.rfqs[0];
  const quotes = latestRfq?.quotes ?? [];
  const po = req?.pos[0];
  const receipt = po?.receipt;

  // Which lifecycle steps are complete (drives the stepper + the next action).
  const done = {
    Declared: true,
    Quoted: !!latestRfq,
    "PO raised": !!po,
    Approved: !!po && po.status !== "PENDING_APPROVAL",
    Received: !!receipt,
    Resolved: event.status === "RESOLVED",
  } as const;
  const currentStep = STEPS.find((s) => !done[s]);

  return (
    <>
      <p className="small">
        <Link href="/">← Dashboard</Link>
      </p>

      <div className="row between">
        <h2 style={{ margin: 0 }}>
          {event.aircraft.tailNumber} · {event.aircraft.type}
        </h2>
        <span className={`badge ${event.status === "RESOLVED" ? "ok" : "aog"}`}>{event.status}</span>
      </div>
      <p className="small muted">
        {event.base.name}
        {event.base.isRural ? " (rural last-mile)" : ""} · declared by {event.declaredBy.name} ·{" "}
        {event.melReference ? `MEL ${event.melReference} · ` : ""}priority {event.priority}
      </p>

      <div className="steps">
        {STEPS.map((s) => (
          <span key={s} className={`step ${done[s] ? "done" : s === currentStep ? "current" : ""}`}>
            {done[s] ? "✓ " : ""}
            {s}
          </span>
        ))}
      </div>

      {req && (
        <div className="card">
          <strong>Requisition</strong>
          <div className="small muted" style={{ marginTop: 4 }}>
            {req.quantity}× {req.part.partNumber} — {req.part.description}
            {req.part.serialized ? " · serialized" : ""} · status {req.status}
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
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Condition</th>
                <th>Cert</th>
                <th>Lead</th>
                <th>Unit price</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((q) => {
                const chosen = po?.supplierId === q.supplierId;
                return (
                  <tr key={q.id}>
                    <td>
                      {q.supplier.name} <span className="muted small">({q.supplier.kind})</span>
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
                          <button className="secondary" type="submit">
                            Select
                          </button>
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

          {po.status === "PENDING_APPROVAL" && (
            <form action={approvePo} style={{ marginTop: 12 }}>
              <input type="hidden" name="poId" value={po.id} />
              <input type="hidden" name="eventId" value={event.id} />
              <button type="submit">Approve PO (approver)</button>
            </form>
          )}
        </div>
      )}

      {/* Receiving with mandatory cert capture */}
      {po && po.status === "ORDERED" && !receipt && (
        <div className="card">
          <strong>Next: receive part</strong>
          <p className="small muted">
            Capture the airworthiness certificate — an uncertified part is not installable.
          </p>
          <form action={receiveGoods}>
            <input type="hidden" name="poId" value={po.id} />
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
              <button type="submit">Receive &amp; certify</button>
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
            <button type="submit">Confirm install &amp; resolve</button>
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
