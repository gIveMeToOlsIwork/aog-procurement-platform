// Seed data for the AOG Procurement & Logistics platform.
//
// Phase 0 walked a single AOG event end to end (users, bases, aircraft, parts,
// suppliers). Phase 4 added predictive stocking, inter-base transfers and
// fleet/spend analytics — and three web dashboards that need *live* data to be
// meaningful. This seed extends the original fixtures into a coherent small-HEMS
// scenario (the live twin of packages/core/src/examples/network.ts) engineered
// so every dashboard panel tells a real story:
//
//   PLANNING  — at least one rural base is BELOW its reorder point for the
//               grounding rotor part, while the hub sits ABOVE its order-up-to
//               level on the same part, so a TRANSFER is the cheaper fix than a
//               buy (a reorder alert + a transfer recommendation appear together).
//   SPEND     — purchase orders across AOG / CRITICAL / ROUTINE priorities with
//               the AOG premium as a ~50-60% majority of spend (the headline).
//   FLEET/SLA — delivered legs across all five providers, with drone / EV cheaper
//               per leg than the human modes, BUT one cheap-provider SLA breach
//               so on-time < 100% ("cheapest isn't always on-time").
//
// Projection conventions (apps/web/lib/network.ts reads the DB this way):
//   core baseId === Base.code; core partNumber === Part.partNumber.
//   position.onHand = Σ StockItem.quantity where condition ∈ {NEW, SV, OH}.
//   demand: ConsumptionEvent over trailing 90d; meanPerDay = sum/90;
//           stdDev = population std-dev of per-day totals.
//   params from Part.{leadTimeDays,serviceLevel,orderCost,holdingCostPerYear}.
//   spend from PurchaseOrder(ORDERED|RECEIVED) → totalPrice / supplier.name /
//           requisition.part.ataChapter / priority via aogEvent?.priority.
//   deliveries from DispatchJob → providerKind / cost / promisedBy / deliveredAt.
//
// Run with: npm run db:seed  (after db:push)

import { readFileSync } from "node:fs";
import { scryptSync } from "node:crypto";
import { PrismaClient } from "@prisma/client";

// Belt-and-braces: this seed WIPES every table. SQLite dev DBs are fair game,
// but a Postgres URL means a real server — require explicit confirmation so a
// mistyped command can't erase production (docker-compose's seed profile sets
// SEED_CONFIRM=yes itself: invoking that profile is the confirmation).
const dbUrl = process.env.DATABASE_URL ?? "";
if (dbUrl.startsWith("postgres") && process.env.SEED_CONFIRM !== "yes") {
  console.error(
    "Refusing to seed a PostgreSQL database: this wipes ALL tables first.\n" +
      "Set SEED_CONFIRM=yes to proceed.",
  );
  process.exit(1);
}

const prisma = new PrismaClient();

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const now = new Date();
const daysAgo = (d) => new Date(now.getTime() - d * DAY_MS);

// ---------------------------------------------------------------------------
// Demo auth — every seeded user shares one password so the demo is friction-free.
// Same `scrypt:<saltHex>:<hashHex>` format apps/web/lib/auth.ts produces and
// verifies; the salt is deterministic here (seed data only — real signups go
// through hashPassword(), which random-salts) so reseeding is reproducible.
// ---------------------------------------------------------------------------
const DEMO_PASSWORD = "aog-demo";
const DEMO_SALT = Buffer.from("aog-demo-seed-salt");
const demoPasswordHash = `scrypt:${DEMO_SALT.toString("hex")}:${scryptSync(
  DEMO_PASSWORD,
  DEMO_SALT,
  64,
).toString("hex")}`;

async function main() {
  // Wipe in FK-safe order so the seed is idempotent. Children before parents;
  // ConsumptionEvent (Phase 4) added to the chain; Session before User (auth).
  await prisma.session.deleteMany();
  // ErpSyncRecord tracks outbound mirror state keyed by entityId; a reseed
  // regenerates every entity id, so old records would dangle. Wipe them too.
  await prisma.erpSyncRecord.deleteMany();
  await prisma.dispatchJob.deleteMany();
  await prisma.goodsReceipt.deleteMany();
  await prisma.purchaseOrder.deleteMany();
  await prisma.quote.deleteMany();
  await prisma.rfq.deleteMany();
  await prisma.requisition.deleteMany();
  await prisma.aogEvent.deleteMany();
  await prisma.consumptionEvent.deleteMany();
  await prisma.stockItem.deleteMany();
  await prisma.part.deleteMany();
  await prisma.supplier.deleteMany();
  await prisma.aircraft.deleteMany();
  await prisma.base.deleteMany();
  await prisma.user.deleteMany();

  // ---------------------------------------------------------------------------
  // People — all log in with DEMO_PASSWORD (printed at the end of the run).
  // ---------------------------------------------------------------------------
  const proc = await prisma.user.create({
    data: {
      email: "proc@hems.example",
      name: "Pat Procurement",
      role: "PROCUREMENT",
      passwordHash: demoPasswordHash,
    },
  });
  const approver = await prisma.user.create({
    data: {
      email: "approver@hems.example",
      name: "Avery Approver",
      role: "APPROVER",
      passwordHash: demoPasswordHash,
    },
  });
  const liaison = await prisma.user.create({
    data: {
      email: "liaison@hems.example",
      name: "Morgan Maintenance",
      role: "MAINTENANCE_LIAISON",
      passwordHash: demoPasswordHash,
    },
  });

  // ---------------------------------------------------------------------------
  // Bases — one non-rural hub holding the central buffer, two rural spokes.
  // (Same spirit as SAMPLE_BASES: a Pacific-Northwest hub + two spokes.)
  // ---------------------------------------------------------------------------
  const sea = await prisma.base.create({
    data: { code: "KSEA-HEMS1", name: "Seattle Hub", lat: 47.45, lng: -122.31, isRural: false },
  });
  const yak = await prisma.base.create({
    // The engineered shortfall base: short on the grounding part, high demand.
    data: { code: "KYKM-HEMS2", name: "Yakima Base (rural)", lat: 46.57, lng: -120.54, isRural: true },
  });
  const eat = await prisma.base.create({
    data: { code: "KEAT-HEMS3", name: "Wenatchee Base (rural)", lat: 47.4, lng: -120.21, isRural: true },
  });

  // ---------------------------------------------------------------------------
  // Aircraft — REAL airframes when prisma/data/real-fleet.json exists (genuine
  // FAA-registry N-numbers/serials/types, built by scripts/ingest/faa-fleet.mjs;
  // mostly Life Flight Network, the actual PNW HEMS operator). Falls back to
  // the three fictional tails so a fresh clone seeds without the ingest step.
  // ---------------------------------------------------------------------------
  let fleet;
  try {
    fleet = JSON.parse(readFileSync(new URL("./data/real-fleet.json", import.meta.url))).aircraft;
  } catch {
    fleet = [
      // Serials/models so effectivity works even without the real FAA fleet:
      // N911HM (H135, MSN 1200 >= 1000) embodies the pitch-link SB.
      { tailNumber: "N911HM", type: "Airbus H135", serial: "1200", faaModel: "EC135 P2+" },
      { tailNumber: "N912HM", type: "Bell 429", serial: "0450", faaModel: "429" },
      { tailNumber: "N913HM", type: "Airbus H145", serial: "20500", faaModel: "MBB-BK117 D-2" },
    ];
  }
  // Round-robin across bases; the first aircraft landing on each base anchors
  // that base's AOG events below (same roles the old fixed trio played).
  const baseRotation = [sea, yak, eat];
  const anchorByBase = new Map();
  const fleetRows = []; // { ac, type, msn } — for the effectivity SB embodiment below
  for (let i = 0; i < fleet.length; i++) {
    const base = baseRotation[i % baseRotation.length];
    const item = fleet[i];
    const msnInt = Number.parseInt(String(item.serial ?? ""), 10);
    const msn = Number.isFinite(msnInt) ? msnInt : null;
    const ac = await prisma.aircraft.create({
      data: {
        tailNumber: item.tailNumber,
        type: item.type,
        baseId: base.id,
        serialNumber: item.serial ?? null, // MSN, genuine from the FAA registry
        msn, // parsed integer for effectivity range checks
        model: item.faaModel ?? null, // OEM model designation
      },
    });
    fleetRows.push({ ac, type: item.type, msn });
    if (!anchorByBase.has(base.id)) anchorByBase.set(base.id, ac);
  }
  const acSea = anchorByBase.get(sea.id);
  const acYak = anchorByBase.get(yak.id);
  const acEat = anchorByBase.get(eat.id);

  // ---------------------------------------------------------------------------
  // Effectivity: a service bulletin whose embodiment changes which tail-rotor
  // pitch-link PN is applicable, embodied on the NEWER H135 airframes (MSN >=
  // 1000). The same failed part then resolves to a different PN across the H135
  // fleet — the IPC "effectivity" problem, on genuine FAA-registry serials.
  // ---------------------------------------------------------------------------
  const sbPitchlink = await prisma.serviceBulletin.create({
    data: {
      ref: "ASB-EC135-65A-012",
      ataChapter: "65 - Tail Rotor",
      title: "Tail-rotor pitch-link — improved rod-end (mod)",
      kind: "mod",
    },
  });
  for (const { ac, type, msn } of fleetRows) {
    if (/H135/.test(type ?? "") && msn != null && msn >= 1000) {
      await prisma.aircraftServiceBulletin.create({
        data: { aircraftId: ac.id, serviceBulletinId: sbPitchlink.id },
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Parts — Phase-4 replenishment policy fields drive the planning dashboard.
  //   ROTOR  : grounding part, HIGH service level (0.98), ~6d lead. EOQ costs
  //            omitted → batch falls back to one lead time of demand.
  //   FILTER : routine consumable, service 0.90, short 3d lead, EOQ costs set
  //            so the EOQ batch path is exercised.
  // ---------------------------------------------------------------------------
  const rotor = await prisma.part.create({
    data: {
      partNumber: "H135-TR-PITCHLINK",
      description: "Tail-rotor pitch control link",
      manufacturer: "Airbus Helicopters",
      ataChapter: "65 - Tail Rotor",
      serialized: true,
      leadTimeDays: 6,
      serviceLevel: 0.98, // grounding part — rarely tolerate a stockout
      weightKg: 2.4,
      lifeLimitHours: 3600,
      lifeLimitCycles: 30000,
      supersededByPn: "H135-TR-PITCHLINK-B", // PN evolution via service bulletin...
      supersedeTriggerSb: "ASB-EC135-65A-012", // ...but only where the SB is embodied
      appliesModel: "H135",
      effectivityNote: "H135 · pitch link superseded by -B post ASB-EC135-65A-012",
      nhaPn: "H135-TR-HUB",
      nhaName: "Tail-rotor hub assembly",
      dimensions: "180 × 40 × 40 mm",
      material: "Aluminium alloy body, steel rod-ends",
    },
  });
  const filter = await prisma.part.create({
    data: {
      partNumber: "GEN-HYD-FILTER",
      description: "Hydraulic filter element",
      manufacturer: "Pall Aerospace",
      ataChapter: "29 - Hydraulics",
      serialized: false,
      shelfLifeDays: 1825,
      leadTimeDays: 3,
      serviceLevel: 0.9,
      orderCost: 25, // fixed cost per replenishment order → EOQ batch
      holdingCostPerYear: 30, // annual holding cost per unit → EOQ batch
      weightKg: 0.4,
      nhaPn: "H135-HYD-MANIFOLD",
      nhaName: "Hydraulic manifold",
      dimensions: "Ø90 × 120 mm",
      material: "Stainless mesh / cellulose element",
    },
  });
  // A third routine part kept for spend-category variety (ATA 33 lighting).
  const lamp = await prisma.part.create({
    data: {
      partNumber: "GEN-AVI-LAMP-LED",
      description: "Anti-collision LED beacon",
      manufacturer: "Whelen",
      ataChapter: "33 - Lights",
      serialized: false,
      leadTimeDays: 4,
      serviceLevel: 0.9,
      orderCost: 15,
      holdingCostPerYear: 18,
      weightKg: 0.6,
      dimensions: "Ø75 × 55 mm",
      material: "Polycarbonate lens, aluminium base",
    },
  });

  // Hazmat + heavy demo parts (Part overview + Phase-5 logistics gating): a
  // lithium main battery (Class 9 dangerous goods → no autonomous/air modes)
  // and a main-gearbox module (heavy enough to exceed both autonomy payloads).
  const battery = await prisma.part.create({
    data: {
      partNumber: "GEN-ELEC-BATT-LI",
      description: "Main ship battery (lithium-ion)",
      manufacturer: "Concorde Battery",
      ataChapter: "24 - Electrical Power",
      serialized: true,
      shelfLifeDays: 1095,
      leadTimeDays: 5,
      serviceLevel: 0.95,
      weightKg: 13.5,
      hazmat: true,
      hazmatClass: "Class 9",
      unNumber: "UN3480",
      nhaPn: "H135-ELEC-BATTBAY",
      nhaName: "Battery bay",
      dimensions: "250 × 200 × 180 mm",
      material: "Lithium-ion cells, steel case",
    },
  });
  const gearbox = await prisma.part.create({
    data: {
      partNumber: "H135-MGB-INPUT",
      description: "Main gearbox input module",
      manufacturer: "Airbus Helicopters",
      ataChapter: "63 - Main Rotor Drive",
      serialized: true,
      leadTimeDays: 12,
      serviceLevel: 0.99,
      weightKg: 64,
      lifeLimitHours: 6000, // time between overhaul
      appliesModel: "H135",
      effectivityNote: "H135 main-rotor drive",
      nhaPn: "H135-MGB",
      nhaName: "Main gearbox assembly",
      dimensions: "520 × 380 × 410 mm",
      material: "Magnesium alloy housing, steel gears",
    },
  });

  // ---------------------------------------------------------------------------
  // Suppliers — varied reliability/lead time so quote selection stays meaningful.
  // ---------------------------------------------------------------------------
  const oem = await prisma.supplier.create({
    data: { name: "Airbus OEM Direct", kind: "OEM", reliability: 0.98, leadTimeHours: 36 },
  });
  const dist = await prisma.supplier.create({
    data: { name: "AvParts Distribution", kind: "DISTRIBUTOR", reliability: 0.9, leadTimeHours: 12 },
  });
  const broker = await prisma.supplier.create({
    data: { name: "QuickAOG Brokers", kind: "BROKER", reliability: 0.75, leadTimeHours: 6 },
  });

  // ===========================================================================
  // STOCK — engineered so the planning dashboard shows a reorder alert AND a
  // transfer recommendation on the rotor part.
  //
  // Reorder math (z(0.98)≈2.05, lead 6d, batch = ceil(meanPerDay·6)):
  //   YAK (shortfall): mean≈1.4/d, σ≈0.9 → ROP≈13, S≈22. onHand 5 ⇒ BELOW (buy 17).
  //   SEA (surplus)  : mean≈1.2/d, σ≈0.8 → ROP≈13, S≈21. onHand 40 ⇒ 19 movable
  //                    surplus above S — enough to cover Yakima's 17-unit deficit
  //                    by transfer instead of a fresh buy.
  //   EAT (healthy)  : mean≈0.9/d, σ≈0.6 → ROP≈9,  S≈15. onHand 14 ⇒ OK.
  // Conditions are mostly NEW/SV (installable); a couple OH to add realism. Only
  // NEW/SV/OH count toward on-hand, so AR units (not seeded here) would not.
  // ===========================================================================
  const stock = async (part, base, quantity, condition, extra = {}) =>
    prisma.stockItem.create({
      data: { partId: part.id, baseId: base.id, quantity, condition, ...extra },
    });

  // Rotor: hub buffer (surplus) vs. rural short base (deficit) vs. healthy base.
  await stock(rotor, sea, 28, "NEW", { serialNumber: "TRPL-SEA-001", certType: "FAA_8130_3", certRef: "8130-SEA-001" });
  await stock(rotor, sea, 12, "SV", { serialNumber: "TRPL-SEA-014", certType: "FAA_8130_3", certRef: "8130-SEA-014" }); // hub total = 40
  await stock(rotor, yak, 5, "NEW", { serialNumber: "TRPL-YAK-003", certType: "FAA_8130_3", certRef: "8130-YAK-003" }); // SHORTFALL
  await stock(rotor, eat, 9, "NEW", { serialNumber: "TRPL-EAT-002", certType: "FAA_8130_3", certRef: "8130-EAT-002" });
  await stock(rotor, eat, 5, "OH", { serialNumber: "TRPL-EAT-009", certType: "EASA_FORM_1", certRef: "EASA-EAT-009" }); // EAT total = 14

  // Filter (lot-tracked consumable): comfortably above ROP everywhere.
  await stock(filter, sea, 60, "NEW", { lotNumber: "FLT-SEA-2026A", expiresAt: daysAgo(-1700) });
  await stock(filter, yak, 22, "NEW", { lotNumber: "FLT-YAK-2026A", expiresAt: daysAgo(-1700) });
  await stock(filter, eat, 18, "SV", { lotNumber: "FLT-EAT-2026A", expiresAt: daysAgo(-1700) });

  // Lamp: small stocks at each base.
  await stock(lamp, sea, 12, "NEW");
  await stock(lamp, yak, 6, "NEW");
  await stock(lamp, eat, 5, "NEW");

  // ===========================================================================
  // CONSUMPTION HISTORY — ~90 days per (part, base). Daily quantities are drawn
  // from a small deterministic-ish generator so meanPerDay / population σ land
  // near the targets the stock levels above were sized against. One event row per
  // unit consumed (occurredAt jittered within the day).
  // ===========================================================================
  // Targets: [meanPerDay, stdDevPerDay-ish] per (part, base).
  const demandTargets = [
    { part: rotor, base: yak, mean: 1.4, jitter: 0.9 }, // at-risk: high demand
    { part: rotor, base: sea, mean: 1.2, jitter: 0.8 },
    { part: rotor, base: eat, mean: 0.9, jitter: 0.6 },
    { part: filter, base: sea, mean: 3.0, jitter: 1.0 },
    { part: filter, base: yak, mean: 1.0, jitter: 0.5 },
    { part: filter, base: eat, mean: 0.8, jitter: 0.5 },
    { part: lamp, base: sea, mean: 0.3, jitter: 0.5 },
    { part: lamp, base: yak, mean: 0.2, jitter: 0.4 },
  ];

  // Tiny seeded PRNG (mulberry32) so reruns produce comparable demand shapes
  // while still giving day-to-day variance for a non-zero std-dev.
  let prngState = 0x9e3779b9;
  const rnd = () => {
    prngState |= 0;
    prngState = (prngState + 0x6d2b79f5) | 0;
    let t = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const consumptionRows = [];
  let consumptionUnits = 0;
  for (const { part, base, mean, jitter } of demandTargets) {
    for (let d = 0; d < 90; d++) {
      // Daily quantity ≈ mean ± jitter, clamped to ≥0 integers.
      const noisy = mean + (rnd() * 2 - 1) * jitter;
      const qty = Math.max(0, Math.round(noisy));
      for (let u = 0; u < qty; u++) {
        const occurredAt = new Date(now.getTime() - d * DAY_MS - Math.floor(rnd() * DAY_MS));
        consumptionRows.push({ partId: part.id, baseId: base.id, quantity: 1, occurredAt });
        consumptionUnits++;
      }
    }
  }
  await prisma.consumptionEvent.createMany({ data: consumptionRows });

  // ===========================================================================
  // SPEND — requisitions + purchase orders across all three priorities. AOG reqs
  // hang off AogEvents (aircraft + base + declaredBy); routine reqs use
  // Requisition.baseId. Amounts are tuned so AOG ≈ 55% of total settled spend.
  //
  // The dashboard derives priority via requisition.aogEvent?.priority ?? ROUTINE,
  // base via aogEvent.base or requisition.base, category via part.ataChapter.
  // ===========================================================================

  // Helper: create an AOG event.
  const aog = async (aircraft, base, priority, melReference, declaredAt, status = "RESOLVED") =>
    prisma.aogEvent.create({
      data: {
        aircraftId: aircraft.id,
        baseId: base.id,
        declaredById: liaison.id,
        priority,
        melReference,
        status,
        declaredAt,
        resolvedAt: status === "RESOLVED" ? new Date(declaredAt.getTime() + 8 * HOUR_MS) : null,
      },
    });

  // Helper: create a requisition (AOG-linked or routine) → PO with given status.
  // Returns { requisition, po } so dispatch legs can attach to specific POs.
  const procure = async ({ part, qty = 1, supplier, totalPrice, status, aogEvent, base }) => {
    const requisition = await prisma.requisition.create({
      data: {
        partId: part.id,
        quantity: qty,
        status: status === "RECEIVED" ? "FULFILLED" : "ORDERED",
        aogEventId: aogEvent ? aogEvent.id : null,
        baseId: aogEvent ? null : base.id, // routine reqs carry their own base
      },
    });
    const po = await prisma.purchaseOrder.create({
      data: {
        requisitionId: requisition.id,
        supplierId: supplier.id,
        status,
        approvedById: approver.id,
        totalPrice,
        createdAt: aogEvent ? aogEvent.declaredAt : daysAgo(20 + Math.floor(rnd() * 40)),
      },
    });
    if (status === "RECEIVED") {
      await prisma.goodsReceipt.create({
        data: {
          poId: po.id,
          condition: "NEW",
          certType: "FAA_8130_3",
          certRef: `8130-${po.id.slice(-6)}`,
        },
      });
    }
    return { requisition, po };
  };

  // --- AOG-priority spend (the premium). Linked to AogEvents. ---------------
  const aog1 = await aog(acYak, yak, "AOG", "MEL 65-10 tail rotor", daysAgo(40));
  await procure({ part: rotor, supplier: oem, totalPrice: 15200, status: "RECEIVED", aogEvent: aog1 });

  const aog2 = await aog(acYak, yak, "AOG", "MEL 65-12 pitch link", daysAgo(18));
  await procure({ part: rotor, supplier: broker, totalPrice: 11400, status: "RECEIVED", aogEvent: aog2 });

  const aog3 = await aog(acEat, eat, "AOG", "MEL 29-04 hydraulics", daysAgo(9));
  await procure({ part: rotor, supplier: oem, totalPrice: 11600, status: "ORDERED", aogEvent: aog3 });

  // --- CRITICAL-priority spend (AogEvents at CRITICAL priority). ------------
  const crit1 = await aog(acEat, eat, "CRITICAL", "MEL 29-07 filter", daysAgo(30));
  await procure({ part: filter, qty: 4, supplier: dist, totalPrice: 6100, status: "RECEIVED", aogEvent: crit1 });

  const crit2 = await aog(acSea, sea, "CRITICAL", "MEL 33-02 beacon", daysAgo(22));
  await procure({ part: lamp, qty: 2, supplier: dist, totalPrice: 3400, status: "RECEIVED", aogEvent: crit2 });

  // --- ROUTINE spend (no AogEvent; req carries baseId). ---------------------
  await procure({ part: rotor, qty: 4, supplier: oem, totalPrice: 11800, status: "RECEIVED", base: sea });
  await procure({ part: filter, qty: 10, supplier: dist, totalPrice: 4300, status: "RECEIVED", base: sea });
  await procure({ part: filter, qty: 6, supplier: dist, totalPrice: 2600, status: "ORDERED", base: yak });
  await procure({ part: lamp, qty: 4, supplier: dist, totalPrice: 1800, status: "RECEIVED", base: eat });

  // --- One LIVE event left at the SOURCING stage so the quote step is visible
  // in the demo (every historical event above jumps straight to a PO). The
  // rotor pitch-link shows the Part overview card with its supersession warning;
  // the three quotes mix our own stock with two external AOG marketplaces, so
  // the cert column and the broker "view on vendor ↗" hand-off render by default.
  const liveAog = await aog(acSea, sea, "AOG", "MEL 65-10 tail-rotor pitch link", daysAgo(0), "SOURCING");
  const liveReq = await prisma.requisition.create({
    data: { partId: rotor.id, quantity: 1, status: "QUOTING", aogEventId: liveAog.id },
  });
  const liveRfq = await prisma.rfq.create({ data: { requisitionId: liveReq.id } });
  await prisma.quote.createMany({
    data: [
      { rfqId: liveRfq.id, supplierId: oem.id, source: "internal", unitPrice: 15200, condition: "NEW", leadTimeHours: 36, certOffered: "FAA_8130_3" },
      { rfqId: liveRfq.id, supplierId: dist.id, source: "ils_network", unitPrice: 13950, condition: "SV", leadTimeHours: 14, certOffered: "EASA_FORM_1" },
      { rfqId: liveRfq.id, supplierId: broker.id, source: "partsbase", unitPrice: 12600, condition: "OH", leadTimeHours: 8, certOffered: "OEM_COC" },
    ],
  });

  // Two LIVE events parked at the dispatch-routing stage (PO ORDERED, not yet
  // dispatched) so the Phase-5 logistics gating is visible in the AOG detail
  // page's provider quotes: the 64 kg gearbox exceeds the autonomous-EV payload
  // (the drone is separately beyond range), and the Class 9 lithium battery is
  // barred from the autonomous modes — both force the "hard turn" onto a
  // human-attended ground mode or a cargo charter. Gearbox priced as an exchange
  // unit so the big-ticket line doesn't dwarf the rest of the spend analytics.
  const heavyAog = await aog(acEat, eat, "AOG", "MEL 63-01 main gearbox input module", daysAgo(0), "SOURCING");
  await procure({ part: gearbox, supplier: oem, totalPrice: 58000, status: "ORDERED", aogEvent: heavyAog });
  const dgAog = await aog(acYak, yak, "CRITICAL", "MEL 24-30 main battery (Li-ion)", daysAgo(0), "SOURCING");
  await procure({ part: battery, supplier: dist, totalPrice: 8200, status: "ORDERED", aogEvent: dgAog });

  // ===========================================================================
  // DISPATCH LEGS — ≥8 completed deliveries across ALL FIVE providers. Each leg
  // gets its own PO (poId is one-to-one). Drone / autonomous_ev are cheaper per
  // leg than the human modes, but ONE drone leg breaches its SLA (deliveredAt >
  // promisedBy) so on-time rate < 100% and "cheapest isn't always on-time" holds.
  //
  // destinationBase, the PO's req base, and the priority are kept consistent.
  // ===========================================================================
  const leg = async ({ provider, base, priority, cost, part, supplier, totalPrice, declaredAt, promisedHrs, deliveredHrs, aircraft }) => {
    let aogEvent = null;
    if (priority !== "ROUTINE") {
      aogEvent = await aog(aircraft, base, priority, `${provider} leg`, declaredAt, "RESOLVED");
    }
    const { po } = await procure({
      part,
      supplier,
      totalPrice,
      status: "RECEIVED",
      aogEvent,
      base,
    });
    const promisedBy = new Date(declaredAt.getTime() + promisedHrs * HOUR_MS);
    const deliveredAt = new Date(declaredAt.getTime() + deliveredHrs * HOUR_MS);
    await prisma.dispatchJob.create({
      data: {
        poId: po.id,
        destinationBaseId: base.id,
        providerKind: provider,
        providerRef: `${provider}-${po.id.slice(-5)}`,
        status: "DELIVERED",
        cost,
        promisedBy,
        deliveredAt,
        etaAt: deliveredAt,
        // The job was created when the need arose, not at seed time. This keeps a
        // weeks-ago delivered leg coherent — and lets the projection fall back to
        // createdAt for declaredAt on ROUTINE legs (no AogEvent) without producing
        // a negative declared→delivered resolution time.
        createdAt: declaredAt,
      },
    });
  };

  // Drone — cheapest. Two on-time, ONE SLA BREACH (delivered after promised).
  await leg({ provider: "DRONE", base: yak, priority: "AOG", cost: 64, part: rotor, supplier: broker, totalPrice: 2100, declaredAt: daysAgo(12), promisedHrs: 4, deliveredHrs: 3, aircraft: acYak });
  await leg({ provider: "DRONE", base: eat, priority: "CRITICAL", cost: 58, part: filter, supplier: dist, totalPrice: 900, declaredAt: daysAgo(11), promisedHrs: 5, deliveredHrs: 4, aircraft: acEat });
  await leg({ provider: "DRONE", base: yak, priority: "AOG", cost: 71, part: rotor, supplier: broker, totalPrice: 2300, declaredAt: daysAgo(7), promisedHrs: 3, deliveredHrs: 5, aircraft: acYak }); // ← SLA BREACH

  // Autonomous EV — next cheapest, on-time.
  await leg({ provider: "AUTONOMOUS_EV", base: eat, priority: "ROUTINE", cost: 78, part: filter, supplier: dist, totalPrice: 700, declaredAt: daysAgo(15), promisedHrs: 8, deliveredHrs: 7, aircraft: acEat });
  await leg({ provider: "AUTONOMOUS_EV", base: yak, priority: "CRITICAL", cost: 70, part: lamp, supplier: dist, totalPrice: 850, declaredAt: daysAgo(6), promisedHrs: 6, deliveredHrs: 6, aircraft: acYak });

  // Human-driven modes — more expensive per leg, on-time.
  await leg({ provider: "HOT_SHOT", base: yak, priority: "AOG", cost: 240, part: rotor, supplier: broker, totalPrice: 3100, declaredAt: daysAgo(20), promisedHrs: 3, deliveredHrs: 2, aircraft: acYak });
  await leg({ provider: "DEDICATED_FLIGHT", base: eat, priority: "AOG", cost: 1850, part: rotor, supplier: oem, totalPrice: 3200, declaredAt: daysAgo(25), promisedHrs: 2, deliveredHrs: 2, aircraft: acEat });
  await leg({ provider: "MANUAL_COURIER", base: sea, priority: "ROUTINE", cost: 120, part: filter, supplier: dist, totalPrice: 500, declaredAt: daysAgo(28), promisedHrs: 10, deliveredHrs: 9, aircraft: acSea });

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  const [users, bases, aircraft, parts, suppliers, stockItems, consumption, aogEvents, requisitions, pos, ordered, received, dispatch] =
    await Promise.all([
      prisma.user.count(),
      prisma.base.count(),
      prisma.aircraft.count(),
      prisma.part.count(),
      prisma.supplier.count(),
      prisma.stockItem.count(),
      prisma.consumptionEvent.count(),
      prisma.aogEvent.count(),
      prisma.requisition.count(),
      prisma.purchaseOrder.count(),
      prisma.purchaseOrder.count({ where: { status: "ORDERED" } }),
      prisma.purchaseOrder.count({ where: { status: "RECEIVED" } }),
      prisma.dispatchJob.count(),
    ]);

  console.log(
    `Seeded: ${users} users, ${bases} bases, ${aircraft} aircraft, ${parts} parts, ` +
      `${suppliers} suppliers, ${stockItems} stock items, ${consumption} consumption events ` +
      `(${consumptionUnits} units), ${aogEvents} AOG events, ${requisitions} requisitions, ` +
      `${pos} purchase orders (${ordered} ORDERED / ${received} RECEIVED), ${dispatch} dispatch legs.`,
  );

  console.log("\nDemo logins (shared password \"" + DEMO_PASSWORD + "\"):");
  for (const u of [proc, approver, liaison]) {
    console.log(`  ${u.email}  (${u.role})`);
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
