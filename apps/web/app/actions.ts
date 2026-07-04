"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  type DispatchRequest,
  type ProviderKind,
  type SupplierKind,
  DEFAULT_SUPPLIER_CONNECTORS,
  advanceDispatch,
  gatherQuotes,
  getProvider,
  makeOffer,
  startDispatch,
} from "@aog/core";
import { prisma } from "@/lib/db";
import { requireRole, requireUser } from "@/lib/auth";
import {
  CERT_TYPES,
  CONDITION_CODES,
  PRIORITIES,
  fromDbToken,
  toDbToken,
  type CertType,
  type ConditionCode,
  type Priority,
} from "@/lib/domain";
import { ORIGIN_HUB } from "@/lib/geo";
import { parseCustody } from "@/lib/aog";

// Every mutating action below opens with requireUser() (or requireRole() where
// the action is authority-gated) — middleware only handles redirect UX, so
// THIS is the auth boundary for writes (see apps/web/lib/auth.ts).

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  if (typeof v !== "string" || v.length === 0) throw new Error(`Missing field: ${key}`);
  return v;
}

/**
 * Parse a positive-integer form field defensively. Anything that isn't a finite
 * integer >= 1 (e.g. "abc" → NaN) falls back to `fallback`, and the value is
 * capped at `max` so a hostile quantity can't overflow into a PO total that is
 * mirrored verbatim into the ERP. The /aog/new form only submits a valid count;
 * this guards the untrusted-payload edge the way str() does for text.
 */
function posInt(formData: FormData, key: string, fallback = 1, max = 9999): number {
  const n = Number(formData.get(key) ?? fallback);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback;
}

/** Declare an AOG event and open a requisition for the needed part. */
export async function declareAog(formData: FormData) {
  // The declarer is whoever is logged in — the audit trail records the real actor.
  const declarer = await requireUser();

  const aircraftId = str(formData, "aircraftId");
  const partId = str(formData, "partId");
  const quantity = posInt(formData, "quantity");
  const priority = str(formData, "priority");
  // priority is a free String column with a fixed vocabulary (drives analytics
  // buckets, badge tones, and the ERP aog_priority field) — reject anything
  // out-of-vocabulary rather than persist it, mirroring receiveGoods.
  if (!PRIORITIES.includes(priority as Priority)) throw new Error("Invalid priority.");
  const melReference = (formData.get("melReference") as string) || null;

  const aircraft = await prisma.aircraft.findUniqueOrThrow({ where: { id: aircraftId } });

  const event = await prisma.aogEvent.create({
    data: {
      aircraftId,
      baseId: aircraft.baseId, // AOG happens at the aircraft's base
      declaredById: declarer.id,
      priority,
      melReference,
      status: "OPEN",
      requisitions: { create: { partId, quantity, status: "OPEN" } },
    },
  });

  redirect(`/aog/${event.id}`);
}

/**
 * Broadcast an RFQ and collect supplier quotes (Phase 2). Quotes come from two
 * places, normalised into the same Quote rows:
 *   1. Internal suppliers on file (priced via @aog/core's shared offer model).
 *   2. External AOG parts networks (ILS / PartsBase) queried through @aog/core's
 *      supplier connectors. Network sellers we hadn't seen before are upserted
 *      as suppliers so a chosen quote can flow into a PO like any other.
 * Ranking/recommendation happens at display time via @aog/core's rankQuotes.
 */
export async function requestQuotes(formData: FormData) {
  await requireUser();

  const requisitionId = str(formData, "requisitionId");
  const eventId = str(formData, "eventId");

  const requisition = await prisma.requisition.findUniqueOrThrow({
    where: { id: requisitionId },
    include: { part: true },
  });
  const rfq = await prisma.rfq.create({ data: { requisitionId } });

  // 1. Internal suppliers — priced with the same model the connectors use.
  const suppliers = await prisma.supplier.findMany();
  for (const s of suppliers) {
    const offer = makeOffer(s.kind as SupplierKind, s.reliability, s.leadTimeHours ?? 24);
    await prisma.quote.create({
      data: {
        rfqId: rfq.id,
        supplierId: s.id,
        source: "internal",
        unitPrice: offer.unitPrice,
        condition: offer.condition,
        leadTimeHours: offer.leadTimeHours,
        certOffered: offer.certOffered,
      },
    });
  }

  // 2. External marketplace networks — fan out, then fold each network seller in.
  const external = await gatherQuotes(DEFAULT_SUPPLIER_CONNECTORS, {
    partNumber: requisition.part.partNumber,
    quantity: requisition.quantity,
    neededBy: new Date(Date.now() + 24 * 3_600_000),
  });
  for (const q of external) {
    const supplier = await upsertNetworkSupplier(q.supplierName, q.supplierKind, q.reliability, q.leadTimeHours);
    await prisma.quote.create({
      data: {
        rfqId: rfq.id,
        supplierId: supplier.id,
        source: q.source,
        unitPrice: q.unitPrice,
        condition: q.condition,
        leadTimeHours: q.leadTimeHours,
        certOffered: q.certOffered ?? null,
      },
    });
  }

  await prisma.requisition.update({ where: { id: requisitionId }, data: { status: "QUOTING" } });
  await prisma.aogEvent.update({ where: { id: eventId }, data: { status: "SOURCING" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Find a network-discovered seller by name, creating it on first sight. */
async function upsertNetworkSupplier(
  name: string,
  kind: SupplierKind,
  reliability: number,
  leadTimeHours: number,
) {
  const existing = await prisma.supplier.findFirst({ where: { name } });
  if (existing) return existing;
  return prisma.supplier.create({ data: { name, kind, reliability, leadTimeHours } });
}

/** Select a quote -> raise a PO pending approval. */
export async function selectQuote(formData: FormData) {
  await requireUser();

  const quoteId = str(formData, "quoteId");
  const eventId = str(formData, "eventId");

  const quote = await prisma.quote.findUniqueOrThrow({
    where: { id: quoteId },
    include: { rfq: { include: { requisition: true } } },
  });
  const req = quote.rfq.requisition;

  await prisma.purchaseOrder.create({
    data: {
      requisitionId: req.id,
      supplierId: quote.supplierId,
      status: "PENDING_APPROVAL",
      totalPrice: quote.unitPrice * req.quantity,
    },
  });
  await prisma.requisition.update({ where: { id: req.id }, data: { status: "ORDERED" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Approve the PO — role-gated: only an APPROVER (or ADMIN) commits the spend. */
export async function approvePo(formData: FormData) {
  // The session user IS the approver of record — no more "first approver on
  // file": the audit trail now names who actually clicked approve.
  const approver = await requireRole("APPROVER", "ADMIN");

  const poId = str(formData, "poId");
  const eventId = str(formData, "eventId");

  // Approval clears the PO to order; the part starts moving only once dispatched.
  await prisma.purchaseOrder.update({
    where: { id: poId },
    data: { status: "ORDERED", approvedById: approver.id },
  });
  revalidatePath(`/aog/${eventId}`);
}

/**
 * Dispatch the approved part via a chosen fulfillment provider (Phase 1).
 * Uses @aog/core to quote the provider (for ETA) and to seed chain of custody.
 */
export async function dispatchVia(formData: FormData) {
  await requireUser();

  const poId = str(formData, "poId");
  const eventId = str(formData, "eventId");
  const kind = str(formData, "providerKind") as ProviderKind;

  const provider = getProvider(kind);
  if (!provider) throw new Error(`Unknown provider: ${kind}`);

  const po = await prisma.purchaseOrder.findUniqueOrThrow({
    where: { id: poId },
    include: { requisition: { include: { part: true, aogEvent: { include: { base: true } } } } },
  });
  const base = po.requisition.aogEvent?.base;
  if (!base) throw new Error("AOG event/base not found for this PO.");

  const request: DispatchRequest = {
    origin: ORIGIN_HUB,
    destination: { lat: base.lat ?? ORIGIN_HUB.lat, lng: base.lng ?? ORIGIN_HUB.lng },
    neededBy: new Date(Date.now() + 24 * 3_600_000),
    part: {
      partNumber: po.requisition.part.partNumber,
      quantity: po.requisition.quantity,
      condition: "NEW",
      weightKg: po.requisition.part.weightKg ?? undefined,
      hazmat: po.requisition.part.hazmat,
    },
  };

  const quote = await provider.quote(request);
  if (!quote.feasible) throw new Error(`${kind} cannot serve this dispatch: ${quote.reason ?? "infeasible"}`);

  const ref = `${kind.toUpperCase().slice(0, 3)}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const snap = startDispatch(kind, ref);

  await prisma.dispatchJob.create({
    data: {
      poId: po.id,
      destinationBaseId: base.id,
      providerKind: toDbToken(kind),
      providerRef: ref,
      status: toDbToken(snap.state),
      etaAt: quote.estimatedArrival ?? null,
      custodyLog: JSON.stringify(snap.custody),
    },
  });
  await prisma.aogEvent.update({ where: { id: eventId }, data: { status: "IN_TRANSIT" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Advance a shipment one step, appending a chain-of-custody event (Phase 1). */
export async function advanceShipment(formData: FormData) {
  await requireUser();

  const dispatchId = str(formData, "dispatchId");
  const eventId = str(formData, "eventId");

  const job = await prisma.dispatchJob.findUniqueOrThrow({ where: { id: dispatchId } });
  const snap = {
    state: fromDbToken(job.status) as ReturnType<typeof startDispatch>["state"],
    // parseCustody yields the persisted shape (string `at`); core's CustodyEvent
    // dates the field, so revive it. advanceDispatch only appends to this list
    // and we JSON.stringify the result, so the round-trip is lossless.
    custody: parseCustody(job.custodyLog).map((c) => ({ ...c, at: new Date(c.at) })),
  };
  const next = advanceDispatch(snap, fromDbToken(job.providerKind) as ProviderKind, job.providerRef ?? "");

  await prisma.dispatchJob.update({
    where: { id: dispatchId },
    data: { status: toDbToken(next.state), custodyLog: JSON.stringify(next.custody) },
  });
  revalidatePath(`/aog/${eventId}`);
}

/** Receive goods with mandatory airworthiness certificate capture. */
export async function receiveGoods(formData: FormData) {
  await requireUser();

  const poId = str(formData, "poId");
  const eventId = str(formData, "eventId");
  const condition = str(formData, "condition") as ConditionCode;
  const certType = str(formData, "certType") as CertType;
  const certRef = str(formData, "certRef");

  // Airworthiness gate: an uncertified part is not installable.
  if (!CONDITION_CODES.includes(condition)) throw new Error("Invalid condition code.");
  if (!CERT_TYPES.includes(certType)) throw new Error("A valid airworthiness certificate is required.");

  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });

  await prisma.goodsReceipt.create({ data: { poId: po.id, condition, certType, certRef } });
  await prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "RECEIVED" } });
  await prisma.requisition.update({ where: { id: po.requisitionId }, data: { status: "FULFILLED" } });
  await prisma.aogEvent.update({ where: { id: eventId }, data: { status: "PART_RECEIVED" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Confirm install and close out the AOG event. */
export async function resolveEvent(formData: FormData) {
  await requireUser();

  const eventId = str(formData, "eventId");
  await prisma.aogEvent.update({
    where: { id: eventId },
    data: { status: "RESOLVED", resolvedAt: new Date() },
  });
  revalidatePath(`/aog/${eventId}`);
}

/**
 * Step the procurement workflow BACK one completed step — an undo for the
 * forward chain (wrong quote picked, wrong provider dispatched, resolved too
 * early). It reverses only the single furthest-forward artifact, then RECOMPUTES
 * the derived AogEvent/Requisition statuses from whatever remains — so it walks
 * cleanly back to the open requisition for BOTH the app-created chain and the
 * seed's shapes (the seed builds a PO with no Rfq, and some with no dispatch;
 * hard-coding the forward-path statuses stranded those in an inconsistent state).
 *
 * Runs in a transaction (atomic multi-write) with idempotent deleteMany deletes,
 * so a double-submit can't half-revert or 500 on an already-removed row. Chain
 * of custody is append-only, so an over-advanced shipment resets to its dispatch
 * entry (clearing deliveredAt/etaAt so SLA no longer counts it delivered).
 * Un-approving is authority-sensitive — kept at requireUser for the demo (so a
 * procurement user can fully walk an event back), but production would role-gate
 * that reversal. The ERP mirror is detection-only + gated, so a reverted
 * PO/receipt just surfaces as drift/missing on reconcile, never as corruption.
 */
export async function stepBackEvent(formData: FormData) {
  await requireUser();
  const eventId = str(formData, "eventId");

  const event = await prisma.aogEvent.findUniqueOrThrow({
    where: { id: eventId },
    include: {
      requisitions: {
        include: {
          rfqs: { orderBy: { createdAt: "desc" } },
          pos: { orderBy: { createdAt: "desc" }, include: { receipt: true, dispatch: true } },
        },
      },
    },
  });
  const req = event.requisitions[0];
  const rfq = req?.rfqs[0];
  const po = req?.pos[0];
  const dispatch = po?.dispatch;
  const receipt = po?.receipt;

  // What SURVIVES the revert — the derived event/req statuses are recomputed from
  // these, so both the app and the seed (no-Rfq / no-dispatch) shapes stay valid.
  let remRfq = !!rfq;
  let remPo = !!po;
  let remDispatch = !!dispatch;
  let remReceipt = !!receipt;

  await prisma.$transaction(async (tx) => {
    if (event.status === "RESOLVED") {
      // un-resolve: nothing deleted; every artifact remains.
    } else if (receipt && po) {
      // un-receive: drop the goods receipt (+ its cert), reopen the PO.
      await tx.goodsReceipt.deleteMany({ where: { id: receipt.id } });
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "ORDERED" } });
      remReceipt = false;
    } else if (dispatch) {
      if (fromDbToken(dispatch.status) === "delivered") {
        // un-deliver: reset the shipment to its initial dispatched hop; clear the
        // delivery/eta so a reset leg isn't still counted delivered by SLA.
        const custody = parseCustody(dispatch.custodyLog);
        await tx.dispatchJob.update({
          where: { id: dispatch.id },
          data: {
            status: toDbToken("dispatched"),
            custodyLog: JSON.stringify(custody.slice(0, 1)),
            deliveredAt: null,
            etaAt: null,
          },
        });
      } else {
        // un-dispatch (from dispatched or in_transit): remove the leg entirely.
        await tx.dispatchJob.deleteMany({ where: { id: dispatch.id } });
        remDispatch = false;
      }
    } else if (po) {
      if (po.status === "ORDERED") {
        // un-approve: back to pending approval, clear the approver of record.
        await tx.purchaseOrder.update({
          where: { id: po.id },
          data: { status: "PENDING_APPROVAL", approvedById: null },
        });
      } else {
        // un-select the quote: drop the PO.
        await tx.purchaseOrder.deleteMany({ where: { id: po.id } });
        remPo = false;
      }
    } else if (rfq) {
      // un-request quotes: drop the RFQ and its quotes.
      await tx.quote.deleteMany({ where: { rfqId: rfq.id } });
      await tx.rfq.deleteMany({ where: { id: rfq.id } });
      remRfq = false;
    } else {
      return; // only "Declared" remains — nothing to step back.
    }

    // Recompute the derived statuses from what REMAINS (never left forward-hardcoded).
    const eventStatus = remReceipt
      ? "PART_RECEIVED"
      : remDispatch
        ? "IN_TRANSIT"
        : remPo || remRfq
          ? "SOURCING"
          : "OPEN";
    await tx.aogEvent.update({ where: { id: eventId }, data: { status: eventStatus, resolvedAt: null } });
    if (req) {
      const reqStatus = remReceipt ? "FULFILLED" : remPo ? "ORDERED" : remRfq ? "QUOTING" : "OPEN";
      await tx.requisition.update({ where: { id: req.id }, data: { status: reqStatus } });
    }
  });

  revalidatePath(`/aog/${eventId}`);
}
