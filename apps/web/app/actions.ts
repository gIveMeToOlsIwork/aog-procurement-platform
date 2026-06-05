"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { CERT_TYPES, CONDITION_CODES, type CertType, type ConditionCode } from "@/lib/domain";

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  if (typeof v !== "string" || v.length === 0) throw new Error(`Missing field: ${key}`);
  return v;
}

/** Declare an AOG event and open a requisition for the needed part. */
export async function declareAog(formData: FormData) {
  const aircraftId = str(formData, "aircraftId");
  const partId = str(formData, "partId");
  const quantity = Math.max(1, Number(formData.get("quantity") ?? 1));
  const priority = str(formData, "priority");
  const melReference = (formData.get("melReference") as string) || null;

  const aircraft = await prisma.aircraft.findUniqueOrThrow({ where: { id: aircraftId } });
  // In Phase 0 the declaring user is the seeded procurement user (auth is Phase 1+).
  const declarer = await prisma.user.findFirstOrThrow({ where: { role: "PROCUREMENT" } });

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

/** Broadcast an RFQ and collect (simulated) supplier quotes. */
export async function requestQuotes(formData: FormData) {
  const requisitionId = str(formData, "requisitionId");
  const eventId = str(formData, "eventId");

  const suppliers = await prisma.supplier.findMany();
  const rfq = await prisma.rfq.create({ data: { requisitionId } });

  // Simulated quoting: brokers are fast but offer lower-condition stock; OEMs are
  // pricier and slower but new + best certs. Real quoting arrives in Phase 2.
  for (const s of suppliers) {
    const isBroker = s.kind === "BROKER";
    const condition: ConditionCode = isBroker ? "SV" : "NEW";
    const certOffered: CertType = s.kind === "OEM" ? "FAA_8130_3" : isBroker ? "EASA_FORM_1" : "FAA_8130_3";
    const base = s.kind === "OEM" ? 4200 : s.kind === "DISTRIBUTOR" ? 3600 : 3100;
    const unitPrice = Math.round(base * (0.85 + s.reliability * 0.3));
    await prisma.quote.create({
      data: {
        rfqId: rfq.id,
        supplierId: s.id,
        unitPrice,
        condition,
        leadTimeHours: s.leadTimeHours ?? 24,
        certOffered,
      },
    });
  }

  await prisma.requisition.update({ where: { id: requisitionId }, data: { status: "QUOTING" } });
  await prisma.aogEvent.update({ where: { id: eventId }, data: { status: "SOURCING" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Select a quote -> raise a PO pending approval. */
export async function selectQuote(formData: FormData) {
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

/** Approve the PO (role-gated to an APPROVER) -> part is ordered / on the way. */
export async function approvePo(formData: FormData) {
  const poId = str(formData, "poId");
  const eventId = str(formData, "eventId");

  const approver = await prisma.user.findFirst({ where: { role: "APPROVER" } });
  if (!approver) throw new Error("No approver on file — approvals are role-gated.");

  await prisma.purchaseOrder.update({
    where: { id: poId },
    data: { status: "ORDERED", approvedById: approver.id },
  });
  await prisma.aogEvent.update({ where: { id: eventId }, data: { status: "IN_TRANSIT" } });
  revalidatePath(`/aog/${eventId}`);
}

/** Receive goods with mandatory airworthiness certificate capture. */
export async function receiveGoods(formData: FormData) {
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
  const eventId = str(formData, "eventId");
  await prisma.aogEvent.update({
    where: { id: eventId },
    data: { status: "RESOLVED", resolvedAt: new Date() },
  });
  revalidatePath(`/aog/${eventId}`);
}
