// Non-destructive fleet sync: bring prisma/data/real-fleet.json into the live
// dev database WITHOUT wiping anything.
//
// Why this exists (and how it differs from prisma/seed.mjs):
//   prisma/seed.mjs deleteMany()s every table and rebuilds the whole demo from
//   scratch — it is the right tool for a fresh DB, but FATAL on the dev DB that
//   already holds hand-curated AOG events, dispatch legs, stock and consumption
//   history we must keep. This script instead UPSERTS aircraft one tail at a
//   time so newly-ingested airframes (e.g. fixed-wing PC-12 / King Air added by
//   the FAA ingest) show up on the live fleet-map dashboard while every existing
//   row survives untouched.
//
// NON-DESTRUCTIVE GUARANTEE:
//   * No deleteMany, no $executeRaw / DDL, no force-reset — this file contains
//     none of those and never will. It only reads bases and create-or-leaves
//     aircraft. grep this file for "delete" and you will find only this comment.
//   * Existing aircraft are NEVER reassigned to a different base (that would
//     move the AOG anchors the seed wired up). At most an existing row's `type`
//     string is corrected if the registry now reports a different model — base,
//     id and all relations are left exactly as they were.
//   * New aircraft are assigned a base by CODE so the dispatch/AOG graph stays
//     coherent: fixed-wing airframes go to the Seattle hub ("KSEA-HEMS1"),
//     realistic for fixed-wing air-medical; new rotorcraft round-robin across
//     all bases so the spokes keep getting airframes too.
//
// Idempotent: run it twice and the second run creates 0 rows and updates 0
// types — it just reprints "already present" for every tail.
//
// Run (from repo root, after the FAA ingest): node scripts/sync-fleet.mjs
//   DATABASE_URL is read from the environment / .env exactly as prisma/seed.mjs
//   relies on. This script makes NO outbound HTTPS calls.

import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// Where new fixed-wing airframes land. Realistic for fixed-wing air-medical:
// the non-rural hub with the runway, not a rural rotor spoke.
const FIXED_WING_HUB_CODE = "KSEA-HEMS1";

// Mirror of FIXED_WING_HINTS in apps/web/lib/fleet-map.ts (categoryOf): the
// `type` string is the ONLY signal the dashboard has for fixed-wing vs rotor,
// so we classify the same way here to pick the right base + print the category.
// Kept in sync with that file by hand (no shared module across web/ and scripts/).
const FIXED_WING_HINTS =
  /\b(king ?air|pc-?12|pilatus|caravan|beech(craft)?|cessna|citation|learjet|kodiak)\b/i;
const categoryOf = (type) => (FIXED_WING_HINTS.test(type ?? "") ? "FIXED_WING" : "HELI");

async function main() {
  // --- Load the registry-backed fleet -------------------------------------
  let fleet;
  try {
    fleet = JSON.parse(
      readFileSync(new URL("../prisma/data/real-fleet.json", import.meta.url)),
    ).aircraft;
  } catch (e) {
    console.error(
      "Could not read prisma/data/real-fleet.json — run the FAA ingest first " +
        "(node scripts/ingest/faa-fleet.mjs).",
    );
    throw e;
  }
  if (!Array.isArray(fleet) || fleet.length === 0) {
    console.error("real-fleet.json has no aircraft[] — nothing to sync.");
    return;
  }

  // --- Resolve bases by CODE (never by array position) --------------------
  const bases = await prisma.base.findMany();
  if (bases.length === 0) {
    console.error(
      "No bases exist yet. Seed the base/demo data first (this sync only adds " +
        "aircraft onto an existing base graph).",
    );
    return;
  }
  const baseByCode = new Map(bases.map((b) => [b.code, b]));

  // Fixed-wing hub: prefer KSEA-HEMS1; if absent, fall back to the first base
  // and say so loudly (the assignment rule is provenance worth surfacing).
  let fixedWingHub = baseByCode.get(FIXED_WING_HUB_CODE);
  if (!fixedWingHub) {
    fixedWingHub = bases[0];
    console.warn(
      `Base "${FIXED_WING_HUB_CODE}" not found — assigning new fixed-wing ` +
        `aircraft to fallback base "${fixedWingHub.code}" (${fixedWingHub.name}).`,
    );
  }

  // Round-robin pointer for NEW rotorcraft only. Stable ordering by code keeps
  // the rotation deterministic across runs.
  const rotorBases = [...bases].sort((a, b) => a.code.localeCompare(b.code));
  let rotorCursor = 0;

  // --- Sync, tail by tail --------------------------------------------------
  const created = []; // { tail, category, baseCode }
  const present = []; // { tail, category, baseCode } (already existed; left in place)
  const retyped = []; // { tail, from, to } (existing row whose type we corrected)

  for (const entry of fleet) {
    const tailNumber = entry.tailNumber;
    const type = entry.type;
    if (!tailNumber || !type) {
      console.warn(
        `Skipping malformed fleet entry (missing tailNumber/type): ${JSON.stringify(entry)}`,
      );
      continue;
    }
    const category = categoryOf(type);

    const existing = await prisma.aircraft.findUnique({ where: { tailNumber } });

    if (existing) {
      // NEVER touch baseId — leave the AOG anchors where they are. Only correct
      // the type string if the registry now disagrees with what we stored.
      if (existing.type !== type) {
        await prisma.aircraft.update({
          where: { tailNumber },
          data: { type },
        });
        retyped.push({ tail: tailNumber, from: existing.type, to: type });
      }
      present.push({ tail: tailNumber, category, baseCode: null });
      continue;
    }

    // NEW airframe — assign a base by the documented rule.
    let base;
    if (category === "FIXED_WING") {
      base = fixedWingHub;
    } else {
      base = rotorBases[rotorCursor % rotorBases.length];
      rotorCursor++;
    }

    await prisma.aircraft.create({
      data: { tailNumber, type, baseId: base.id },
    });
    created.push({ tail: tailNumber, category, baseCode: base.code });
  }

  // --- Summary -------------------------------------------------------------
  const totalAircraft = await prisma.aircraft.count();

  console.log(
    `Fleet sync complete (non-destructive): ${created.length} created, ` +
      `${present.length} already present, ${retyped.length} retyped. ` +
      `${totalAircraft} aircraft total in DB.`,
  );

  if (created.length) {
    console.log("\nCreated:");
    for (const c of created) {
      console.log(`  + ${c.tail.padEnd(8)} ${c.category.padEnd(10)} -> base ${c.baseCode}`);
    }
  }
  if (retyped.length) {
    console.log("\nRetyped (base untouched):");
    for (const r of retyped) {
      console.log(`  ~ ${r.tail.padEnd(8)} "${r.from}" -> "${r.to}"`);
    }
  }
  if (present.length) {
    console.log("\nAlready present (left in place):");
    for (const p of present) {
      console.log(`  = ${p.tail.padEnd(8)} ${p.category}`);
    }
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
