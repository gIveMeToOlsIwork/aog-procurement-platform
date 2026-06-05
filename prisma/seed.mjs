// Seed data for Phase 0 — enough to walk a full AOG event end to end.
// Run with: npm run db:seed  (after db:push)

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // Wipe in FK-safe order so the seed is idempotent.
  await prisma.dispatchJob.deleteMany();
  await prisma.goodsReceipt.deleteMany();
  await prisma.purchaseOrder.deleteMany();
  await prisma.quote.deleteMany();
  await prisma.rfq.deleteMany();
  await prisma.requisition.deleteMany();
  await prisma.aogEvent.deleteMany();
  await prisma.stockItem.deleteMany();
  await prisma.part.deleteMany();
  await prisma.supplier.deleteMany();
  await prisma.aircraft.deleteMany();
  await prisma.base.deleteMany();
  await prisma.user.deleteMany();

  // People
  await prisma.user.create({
    data: { email: "proc@hems.example", name: "Pat Procurement", role: "PROCUREMENT" },
  });
  await prisma.user.create({
    data: { email: "approver@hems.example", name: "Avery Approver", role: "APPROVER" },
  });

  // Bases
  const sea = await prisma.base.create({
    data: { code: "KSEA-HEMS1", name: "Seattle Base", lat: 47.45, lng: -122.31, isRural: false },
  });
  const yak = await prisma.base.create({
    data: { code: "KYKM-HEMS2", name: "Yakima Base (rural)", lat: 46.57, lng: -120.54, isRural: true },
  });

  // Aircraft
  await prisma.aircraft.create({
    data: { tailNumber: "N911HM", type: "Airbus H135", baseId: sea.id },
  });
  await prisma.aircraft.create({
    data: { tailNumber: "N912HM", type: "Bell 429", baseId: yak.id },
  });

  // Parts
  await prisma.part.create({
    data: {
      partNumber: "H135-HYD-PUMP-01",
      description: "Main hydraulic pump",
      manufacturer: "Airbus Helicopters",
      ataChapter: "29 - Hydraulics",
      serialized: true,
    },
  });
  await prisma.part.create({
    data: {
      partNumber: "B429-TRGB-SEAL",
      description: "Tail rotor gearbox seal kit",
      manufacturer: "Bell",
      ataChapter: "65 - Tail Rotor",
      serialized: false,
      shelfLifeDays: 1825,
    },
  });
  await prisma.part.create({
    data: {
      partNumber: "GEN-AVI-LAMP-LED",
      description: "Anti-collision LED beacon",
      manufacturer: "Whelen",
      ataChapter: "33 - Lights",
      serialized: false,
    },
  });

  // Suppliers — varied reliability/lead time so quote selection is meaningful.
  await prisma.supplier.create({
    data: { name: "Airbus OEM Direct", kind: "OEM", reliability: 0.98, leadTimeHours: 36 },
  });
  await prisma.supplier.create({
    data: { name: "AvParts Distribution", kind: "DISTRIBUTOR", reliability: 0.9, leadTimeHours: 12 },
  });
  await prisma.supplier.create({
    data: { name: "QuickAOG Brokers", kind: "BROKER", reliability: 0.75, leadTimeHours: 6 },
  });

  console.log("Seeded: 2 users, 2 bases, 2 aircraft, 3 parts, 3 suppliers.");
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
