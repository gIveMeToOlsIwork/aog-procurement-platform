// Build a REAL air-medical fleet from the FAA Releasable Aircraft Registry —
// rotorcraft plus the fixed-wing types that fly longer-range patient transfers.
//
// Input:  .cache/faa/MASTER.txt + ACFTREF.txt (download + extract first — see
//         docs; ~70MB zip from registry.faa.gov/database/ReleasableAircraft.zip)
// Output: prisma/data/real-fleet.json — genuine N-numbers, serials, types and
//         registrant names for the model families our seed fleet pretends to
//         be: the HEMS helicopters (Airbus EC135/H135, Bell 429, Airbus
//         H145/BK117) and the fixed-wing air-ambulances (Pilatus PC-12,
//         Beechcraft King Air). The seed uses this file when present, so
//         `npm run db:seed` loads aircraft that actually exist in the FAA
//         registry, registered to real air-medical operators.
//
// Selection: aircraft of those model families, preferring registrants whose
// names look like air-medical operators (AIR METHODS, METRO AVIATION, LIFE
// FLIGHT, REACH, etc.), then Pacific-Northwest states to match our bases.
//
// Run: node scripts/ingest/faa-fleet.mjs

import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const FAA_DIR = `${root}.cache/faa`;
const OUT = `${root}prisma/data/real-fleet.json`;

// Model families we seed. Each declares which ACFTREF TYPE-ACFT code(s) it may
// match, because rotor and fixed-wing now coexist and the code disambiguates
// them: "6" = rotorcraft, "4" = single-engine fixed wing, "5" = multi-engine
// fixed wing. So the single-turboprop PC-12 is a 4, while the twin-turboprop
// King Air is a 5 — the family carries its own code(s) rather than one global
// gate. `match` tests ACFTREF MODEL (uppercased); `mfr`, when present, must
// ALSO match the MFR field. We anchor on MFR for the fixed-wing twins because
// their MODEL cells are bare numbers ("200", "B200", "350") that would collide
// with unrelated type-5 airframes — the brand lives only in the MFR field
// there. The rotor families and the PC-12 carry unambiguous MODEL tokens, so
// they need no MFR anchor.
const MODEL_FAMILIES = [
  { types: ["6"], match: /EC135|EC 135|H135/, brand: "Airbus", family: "H135" },
  { types: ["6"], match: /^429$|BELL 429|429GX/, brand: "Bell", family: "429" },
  { types: ["6"], match: /BK 117|BK117|H145/, brand: "Airbus", family: "H145" },
  // Single-turboprop air-ambulance (type 4). The "PC-12" token is unique in the
  // registry, so MODEL alone is safe — no MFR anchor needed.
  { types: ["4"], match: /^PC-?12\b/, brand: "Pilatus", family: "PC-12" },
  // Twin-turboprop air-ambulance (type 5). MFR-anchored to the Beech lineage,
  // and we drop the military RC-12/C-12/U-21/T-44 derivatives so the EMS fleet
  // stays civilian. A200CT/B200CT is Beech's military model number for the
  // RC-12 Guardrail; those rows often spell only "A200CT" (no "RC-12" token),
  // so we exclude the 200CT designation directly or they slip past the
  // RC-12/C-12 tokens above.
  {
    types: ["5"],
    mfr: /BEECH|RAYTHEON|HAWKER/,
    match: /KING ?AIR|^(A|B)?200(GT|CT)?$|^(B)?300$|^(B-?)?350[A-Z]?$/,
    exclude: /RC-12|C-12|U-21|T-44|200CT/,
    brand: "Beechcraft",
    family: "King Air",
  },
];

// Real air-medical operators (registrant NAME substring, uppercase).
const AIRMED = [
  "AIR METHODS",
  "METRO AVIATION",
  "LIFE FLIGHT",
  "LIFEFLIGHT",
  "REACH AIR",
  "AIRLIFT",
  "MED-TRANS",
  "GUARDIAN FLIGHT",
  "PHI AIR MEDICAL",
  "STAT MEDEVAC",
  "MERCY AIR",
  "AIR EVAC",
];

const PNW_STATES = new Set(["WA", "OR", "ID", "MT", "AK"]);

const stripBom = (s) => s.replace(/^﻿/, "");
const cells = (line) => stripBom(line).split(",").map((c) => c.trim());

async function eachLine(file, fn) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let header = true;
  for await (const line of rl) {
    if (header) { header = false; continue; }
    if (line.trim()) fn(line);
  }
}

if (!existsSync(`${FAA_DIR}/MASTER.txt`)) {
  console.error(`Missing ${FAA_DIR}/MASTER.txt — download + extract the FAA registry first.`);
  process.exit(1);
}

// --- 1. ACFTREF: MFR-MDL CODE -> model family -------------------------------
const codeToType = new Map(); // code -> { brand, family, model }
await eachLine(`${FAA_DIR}/ACFTREF.txt`, (line) => {
  const c = cells(line);
  const [code, mfr, model, typeAcft] = [c[0], c[1] ?? "", c[2] ?? "", c[3] ?? ""];
  const MODEL = model.toUpperCase();
  const MFR = mfr.toUpperCase();
  for (const fam of MODEL_FAMILIES) {
    // The TYPE-ACFT code must be one this family admits — that is what keeps
    // rotor (6) and fixed-wing (4/5) from colliding now that they share a list.
    if (!fam.types.includes(typeAcft)) continue;
    if (fam.exclude && fam.exclude.test(MODEL)) continue;
    if (fam.mfr && !fam.mfr.test(MFR)) continue;
    if (fam.match.test(MODEL)) {
      codeToType.set(code, { brand: fam.brand, family: fam.family, model, mfr });
      return;
    }
  }
});
console.log(`ACFTREF: ${codeToType.size} type codes match our model families`);

// --- 2. MASTER: registered aircraft of those types ---------------------------
const candidates = [];
await eachLine(`${FAA_DIR}/MASTER.txt`, (line) => {
  const c = cells(line);
  const type = codeToType.get(c[2]);
  if (!type) return;
  const name = (c[6] ?? "").toUpperCase();
  const state = c[10] ?? "";
  candidates.push({
    tailNumber: `N${c[0]}`,
    serial: c[1],
    yearMfr: c[4] || null,
    registrant: c[6],
    state,
    type: `${type.brand} ${type.family}`,
    faaModel: type.model,
    // Mode S transponder hex — the icao24 key OpenSky tracks aircraft by.
    icao24: (c[33] ?? "").trim().toLowerCase() || null,
    airmed: AIRMED.some((k) => name.includes(k)),
    pnw: PNW_STATES.has(state),
  });
});
console.log(`MASTER: ${candidates.length} registered aircraft across the families`);

// --- 3. Pick the fleet: airmed first, PNW preferred, mix of families --------
const score = (a) => (a.airmed ? 2 : 0) + (a.pnw ? 1 : 0);
const byFamily = new Map();
for (const a of candidates) {
  const list = byFamily.get(a.type) ?? [];
  list.push(a);
  byFamily.set(a.type, list);
}

// Rotorcraft are the operational core of a HEMS fleet, so we keep three of
// each; the fixed-wing types are a thinner long-range tier (a couple of real
// PNW airframes) and exist to make the map's fixed-wing icon truthful, not to
// out-number the helicopters. Type "4"/"5" families are the fixed-wing ones.
const ROTOR_PER_FAMILY = 3;
const FIXED_WING_PER_FAMILY = 2;
const fixedWingLabels = new Set(
  MODEL_FAMILIES.filter((f) => f.types.some((t) => t === "4" || t === "5")).map(
    (f) => `${f.brand} ${f.family}`,
  ),
);
const targetFor = (label) =>
  fixedWingLabels.has(label) ? FIXED_WING_PER_FAMILY : ROTOR_PER_FAMILY;

const fleet = [];
const fixedWingPicked = [];
for (const [family, list] of byFamily) {
  list.sort((a, b) => score(b) - score(a) || a.tailNumber.localeCompare(b.tailNumber));
  const picked = list.slice(0, targetFor(family));
  fleet.push(...picked);
  if (fixedWingLabels.has(family)) fixedWingPicked.push(...picked);
  console.log(
    `${family}: ${list.length} registered, picked ${picked.length} ` +
      `(${picked.filter((p) => p.airmed).length} air-medical operators)`,
  );
}

fleet.sort((a, b) => a.type.localeCompare(b.type) || a.tailNumber.localeCompare(b.tailNumber));

mkdirSync(`${root}prisma/data`, { recursive: true });
writeFileSync(
  OUT,
  JSON.stringify(
    {
      source: "FAA Releasable Aircraft Registry (registry.faa.gov)",
      note: "Genuine N-numbers/serials/registrants; selected for HEMS rotorcraft + fixed-wing air-ambulance model families + air-medical operators.",
      aircraft: fleet.map(({ airmed, pnw, ...a }) => a),
    },
    null,
    2,
  ),
);
const rotorCount = fleet.length - fixedWingPicked.length;
console.log(
  `\nWrote ${fleet.length} aircraft -> prisma/data/real-fleet.json ` +
    `(${rotorCount} rotorcraft, ${fixedWingPicked.length} fixed-wing)`,
);
for (const a of fleet) console.log(`  ${a.tailNumber}  ${a.type}  (${a.registrant.trim()}, ${a.state})`);
