// Build a REAL HEMS helicopter fleet from the FAA Releasable Aircraft Registry.
//
// Input:  .cache/faa/MASTER.txt + ACFTREF.txt (download + extract first — see
//         docs; ~70MB zip from registry.faa.gov/database/ReleasableAircraft.zip)
// Output: prisma/data/real-fleet.json — genuine N-numbers, serials, types and
//         registrant names for the helicopter models our seed fleet pretends
//         to be (Airbus EC135/H135, Bell 429, Airbus H145/BK117). The seed
//         uses this file when present, so `npm run db:seed` loads aircraft
//         that actually exist in the FAA registry, registered to real air-
//         medical operators.
//
// Selection: rotorcraft of the three model families, preferring registrants
// whose names look like air-medical operators (AIR METHODS, METRO AVIATION,
// LIFE FLIGHT, REACH, etc.), then Pacific-Northwest states to match our bases.
//
// Run: node scripts/ingest/faa-fleet.mjs

import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const FAA_DIR = `${root}.cache/faa`;
const OUT = `${root}prisma/data/real-fleet.json`;

// Model families we seed: substring match against ACFTREF MODEL (uppercase).
const MODEL_FAMILIES = [
  { match: /EC135|EC 135|H135/, brand: "Airbus", family: "H135" },
  { match: /^429$|BELL 429|429GX/, brand: "Bell", family: "429" },
  { match: /BK 117|BK117|H145/, brand: "Airbus", family: "H145" },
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
  if (typeAcft !== "6") return; // 6 = rotorcraft
  for (const fam of MODEL_FAMILIES) {
    if (fam.match.test(model.toUpperCase())) {
      codeToType.set(code, { brand: fam.brand, family: fam.family, model, mfr });
      return;
    }
  }
});
console.log(`ACFTREF: ${codeToType.size} rotorcraft type codes match our model families`);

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

const FLEET_PER_FAMILY = 3;
const fleet = [];
for (const [family, list] of byFamily) {
  list.sort((a, b) => score(b) - score(a) || a.tailNumber.localeCompare(b.tailNumber));
  const picked = list.slice(0, FLEET_PER_FAMILY);
  fleet.push(...picked);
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
      note: "Genuine N-numbers/serials/registrants; selected for HEMS model families + air-medical operators.",
      aircraft: fleet.map(({ airmed, pnw, ...a }) => a),
    },
    null,
    2,
  ),
);
console.log(`\nWrote ${fleet.length} aircraft -> prisma/data/real-fleet.json`);
for (const a of fleet) console.log(`  ${a.tailNumber}  ${a.type}  (${a.registrant.trim()}, ${a.state})`);
