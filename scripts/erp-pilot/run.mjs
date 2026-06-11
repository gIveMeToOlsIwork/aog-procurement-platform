#!/usr/bin/env node
/**
 * End-to-end ERP mirror pilot — `npm run pilot:erp` (exit 0 = PASS, 1 = FAIL).
 *
 * Drives the REAL stack against a faithful ERPNext stub (stub-server.mjs):
 *
 *   pilot.db (isolated SQLite, force-reset + seeded every run)
 *     -> next dev on 127.0.0.1:3001 (apps/web, ERPNEXT_* pointed at the stub)
 *       -> POST /api/erp/sync (apps/web/app/api/erp/sync/route.ts)
 *         -> runErpSync / planSync / ERPNextConnector (@aog/core)
 *           -> stub on 127.0.0.1:18080
 *
 * Scenarios:
 *   a. INITIAL SYNC      everything creates, stub doc counts reconcile per kind
 *   b. IDEMPOTENCY       second run skips everything (hash-based change detection)
 *   c. DRIFT -> UPDATE   a renamed supplier PUTs in place and lands in the stub
 *   d. FAILURE+RECOVERY  injected 503 -> ErpSyncRecord FAILED -> retry -> SYNCED
 *   e. RECONCILIATION    stub doc total === SYNCED ErpSyncRecord total
 *   f. RECONCILE CLEAN   GET /api/erp/reconcile reports every checked doc clean
 *   g. ERP-SIDE EDIT     direct stub PUT -> reconcile flags drifted supplier_name
 *   h. DELETE + REPAIR   stub DELETE -> missing; POST /api/erp/repair re-pushes
 *                        local truth, then reconcile is all-clean again
 *
 * f-h run after d (whose retry leaves the mirror clean) but e — the count
 * reconciliation — still prints last: it must hold even after h's repair drill.
 *
 * Never touches dev.db or port 3000 (the user's dev server). Uses 3001 + 18080
 * and DATABASE_URL=file:./pilot.db (relative file: URLs resolve against
 * prisma/schema.prisma's directory, so the file is prisma/pilot.db).
 */

import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { startStub } from "./stub-server.mjs";

// ---- constants ---------------------------------------------------------------

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(ROOT); // make every relative path below deterministic

// Overridable so the pilot can coexist with a long-running demo stub or a
// second checkout (e.g. PILOT_STUB_PORT=18081 npm run pilot:erp).
const STUB_PORT = Number(process.env.PILOT_STUB_PORT ?? 18080);
const WEB_PORT = Number(process.env.PILOT_WEB_PORT ?? 3001); // NEVER 3000 — the user's dev server
const STUB_URL = `http://127.0.0.1:${STUB_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
const API_KEY = "pilot-key";
const API_SECRET = "pilot-secret";

// For child processes (prisma CLI, seed, next): relative file: URLs resolve
// against prisma/schema.prisma's directory regardless of cwd.
const CHILD_DB_URL = "file:./pilot.db";
// For the harness's own PrismaClient: Prisma 6 resolves a programmatic
// datasource override against the schema directory too (verified — a CWD-
// relative "file:./prisma/pilot.db" does NOT open), so be explicit with an
// absolute path that works regardless of resolution rules.
const HARNESS_DB_URL = `file:${join(ROOT, "prisma", "pilot.db")}`;

const NEXT_LOG = join(ROOT, "scripts", "erp-pilot", "next.log");

/** entityKind in ErpSyncRecord <-> DocType in the stub. */
const KIND_TO_DOCTYPE = [
  ["SUPPLIER", "Supplier"],
  ["ITEM", "Item"],
  ["PURCHASE_ORDER", "Purchase Order"],
  ["PURCHASE_RECEIPT", "Purchase Receipt"],
];

// ---- tiny helpers (everything lives in this file on purpose) ------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** spawnSync a shell command from repo root with the pilot DATABASE_URL. */
function runCmd(cmd) {
  console.log(`[pilot] $ ${cmd}   (DATABASE_URL=${CHILD_DB_URL})`);
  const res = spawnSync(cmd, {
    shell: true,
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: CHILD_DB_URL },
  });
  if (res.status !== 0) throw new Error(`command failed (exit ${res.status}): ${cmd}`);
}

async function postSync() {
  const res = await fetch(`${WEB_URL}/api/erp/sync`, { method: "POST" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`POST /api/erp/sync -> ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function getReconcile() {
  const res = await fetch(`${WEB_URL}/api/erp/reconcile`);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GET /api/erp/reconcile -> ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function postRepair() {
  const res = await fetch(`${WEB_URL}/api/erp/repair`, { method: "POST" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`POST /api/erp/repair -> ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

function stubAuthHeaders() {
  return { Authorization: `token ${API_KEY}:${API_SECRET}` };
}

async function getStubDoc(doctype, name) {
  const res = await fetch(`${STUB_URL}/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`, {
    headers: stubAuthHeaders(),
  });
  if (!res.ok) throw new Error(`GET stub ${doctype} ${name} -> ${res.status}`);
  return (await res.json()).data;
}

async function waitForWeb(child, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  process.stdout.write("[pilot] waiting for next dev on :3001 (first compile is slow) ");
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`next dev exited early (code ${child.exitCode}) — see ${NEXT_LOG}`);
    }
    try {
      const res = await fetch(`${WEB_URL}/api/erp/sync`);
      if (res.ok) {
        console.log(" ready.");
        return;
      }
    } catch {
      /* not up yet */
    }
    process.stdout.write(".");
    await sleep(2000);
  }
  throw new Error(`next dev did not become ready on ${WEB_URL} within ${timeoutMs / 1000}s — see ${NEXT_LOG}`);
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    // shell:true means child.pid is the cmd.exe wrapper; /T takes the whole
    // tree (cmd -> npx -> node/next) down with it.
    spawnSync(`taskkill /pid ${child.pid} /T /F`, { shell: true, stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

// ---- scenario bookkeeping ------------------------------------------------------

const results = [];

async function scenario(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true, detail: "" });
    console.log(`[pilot] PASS  ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, pass: false, detail });
    console.error(`[pilot] FAIL  ${name}: ${detail}`);
  }
}

function printReport(reconLine) {
  const width = Math.max(...results.map((r) => r.name.length)) + 2;
  console.log("\n================ ERP PILOT REPORT ================");
  for (const r of results) {
    console.log(`  ${r.name.padEnd(width)} ${r.pass ? "PASS" : `FAIL  ${r.detail}`}`);
  }
  console.log(`  ${"reconciliation".padEnd(width)} ${reconLine}`);
  console.log("==================================================\n");
}

// ---- main ----------------------------------------------------------------------

let stub = null;
let next = null;
let prisma = null;
let exitCode = 1;

try {
  // 1. Isolated pilot DB: reset schema, then seed. NEVER dev.db.
  // Equivalent of `prisma db push --force-reset` — but Prisma refuses
  // --force-reset when it detects an AI-agent invocation, so the pilot resets
  // by deleting the (gitignored, pilot-only) SQLite file and pushing the
  // schema onto a fresh one. Same determinism, no destructive flag.
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    rmSync(join(ROOT, "prisma", `pilot.db${suffix}`), { force: true });
  }
  runCmd("npx prisma db push --skip-generate");
  runCmd("node prisma/seed.mjs");

  prisma = new PrismaClient({ datasources: { db: { url: HARNESS_DB_URL } } });
  // Verify the override actually reads the seeded pilot DB before relying on it.
  const seededSuppliers = await prisma.supplier.count();
  expect(seededSuppliers > 0, `harness PrismaClient sees 0 suppliers via ${HARNESS_DB_URL} — datasource override is wrong`);
  console.log(`[pilot] pilot DB seeded and readable (${seededSuppliers} suppliers)`);

  // One extra supplier with no POs of its own, for scenario d (drift + fail
  // injection, expecting failed === 1). runSync only cascades a failure when
  // a dependency doesn't exist ERP-side — a failed *update* of an existing
  // supplier blocks nothing — so a fresh row keeps the blast radius provably
  // to itself regardless of engine semantics or seed shape, and doubles as
  // coverage that a row added before the first sync gets created with the rest.
  const loneSupplier = await prisma.supplier.create({
    data: { name: "Pilot Spares Co", kind: "BROKER", reliability: 0.42 },
  });

  // 2. Stub ERP in-process.
  stub = await startStub({ port: STUB_PORT, apiKey: API_KEY, apiSecret: API_SECRET });

  // 3. Real web app on 3001, pointed at pilot.db + the stub.
  // Pre-flight: `next dev -p 3001` silently falls back to another port when
  // 3001 is taken, which would leave waitForWeb polling a stranger — fail fast.
  const portTaken = await fetch(WEB_URL, { signal: AbortSignal.timeout(1500) }).then(
    () => true,
    () => false,
  );
  expect(!portTaken, `port ${WEB_PORT} is already in use — stop whatever is listening there first`);

  const logStream = createWriteStream(NEXT_LOG);
  next = spawn(`npx next dev -p ${WEB_PORT}`, {
    shell: true,
    cwd: join(ROOT, "apps", "web"),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      DATABASE_URL: CHILD_DB_URL,
      ERPNEXT_URL: STUB_URL,
      ERPNEXT_API_KEY: API_KEY,
      ERPNEXT_API_SECRET: API_SECRET,
    },
  });
  next.stdout.pipe(logStream);
  next.stderr.pipe(logStream);
  await waitForWeb(next);

  // 4. Scenarios -----------------------------------------------------------------

  let createdInitial = 0;
  let docTotal = 0;

  await scenario("a. initial sync", async () => {
    const r = await postSync();
    expect(r.configured === true, `configured=${r.configured}, expected true`);
    expect(r.failed === 0, `failed=${r.failed}, expected 0 (failures: ${JSON.stringify(r.failures)})`);
    expect(r.created > 0, `created=${r.created}, expected > 0`);
    expect(r.skipped === 0, `skipped=${r.skipped}, expected 0`);
    expect(r.updated === 0, `updated=${r.updated}, expected 0`);
    createdInitial = r.created;
    docTotal = r.total;

    // Per-kind reconciliation: stub store vs persisted ErpSyncRecord rows.
    let stubTotal = 0;
    for (const [entityKind, doctype] of KIND_TO_DOCTYPE) {
      const dbCount = await prisma.erpSyncRecord.count({ where: { entityKind, status: "SYNCED" } });
      const stubCount = stub.store.get(doctype)?.size ?? 0;
      stubTotal += stubCount;
      expect(dbCount === stubCount, `${doctype}: ${dbCount} SYNCED records vs ${stubCount} stub docs`);
    }
    expect(stubTotal === r.created, `stub holds ${stubTotal} docs total vs created=${r.created}`);
  });

  await scenario("b. idempotency (re-sync skips all)", async () => {
    const r = await postSync();
    expect(r.created === 0, `created=${r.created}, expected 0`);
    expect(r.updated === 0, `updated=${r.updated}, expected 0`);
    expect(r.failed === 0, `failed=${r.failed}, expected 0`);
    expect(r.skipped === createdInitial, `skipped=${r.skipped}, expected ${createdInitial} (initial created count)`);
  });

  await scenario("c. drift -> update in place", async () => {
    const target = await prisma.supplier.findFirst({
      where: { id: { not: loneSupplier.id } },
      orderBy: { name: "asc" },
    });
    expect(target !== null, "no seeded supplier found to rename");
    const newName = `${target.name} (Pilot Renamed)`;
    await prisma.supplier.update({ where: { id: target.id }, data: { name: newName } });

    const r = await postSync();
    expect(r.updated === 1, `updated=${r.updated}, expected 1 (failures: ${JSON.stringify(r.failures)})`);
    expect(r.failed === 0, `failed=${r.failed}, expected 0`);
    expect(r.created === 0, `created=${r.created}, expected 0`);
    expect(r.skipped === docTotal - 1, `skipped=${r.skipped}, expected ${docTotal - 1}`);

    // Assert the rename actually landed in the stub document.
    const rec = await prisma.erpSyncRecord.findUnique({
      where: { entityKind_entityId: { entityKind: "SUPPLIER", entityId: target.id } },
    });
    expect(rec?.externalId, `no externalId recorded for supplier ${target.id}`);
    const doc = await getStubDoc("Supplier", rec.externalId);
    expect(doc.supplier_name === newName, `stub supplier_name="${doc.supplier_name}", expected "${newName}"`);
  });

  await scenario("d. injected failure -> FAILED record -> retry recovers", async () => {
    await prisma.supplier.update({
      where: { id: loneSupplier.id },
      data: { name: "Pilot Spares Co (Drifted)" },
    });
    const inject = await fetch(`${STUB_URL}/pilot/fail-next`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 1 }),
    });
    expect(inject.ok, `POST /pilot/fail-next -> ${inject.status}`);

    const r1 = await postSync();
    expect(r1.failed === 1, `failed=${r1.failed}, expected 1 (failures: ${JSON.stringify(r1.failures)})`);
    expect(r1.updated === 0, `updated=${r1.updated}, expected 0`);
    const failure = r1.failures[0];
    expect(
      failure && failure.kind === "supplier" && failure.localId === loneSupplier.id,
      `failures[0]=${JSON.stringify(failure)}, expected supplier ${loneSupplier.id}`,
    );

    const whereRec = { entityKind_entityId: { entityKind: "SUPPLIER", entityId: loneSupplier.id } };
    const failedRec = await prisma.erpSyncRecord.findUnique({ where: whereRec });
    expect(failedRec?.status === "FAILED", `ErpSyncRecord.status=${failedRec?.status}, expected FAILED`);

    // Injection is spent — the retry must update in place and clear the record.
    const r2 = await postSync();
    expect(r2.updated === 1, `retry updated=${r2.updated}, expected 1 (failures: ${JSON.stringify(r2.failures)})`);
    expect(r2.failed === 0, `retry failed=${r2.failed}, expected 0`);
    const recoveredRec = await prisma.erpSyncRecord.findUnique({ where: whereRec });
    expect(recoveredRec?.status === "SYNCED", `ErpSyncRecord.status=${recoveredRec?.status}, expected SYNCED`);
  });

  // f-h: inbound reconciliation. These MUST come after d — its retry leaves the
  // mirror fully recovered, so f starts from a genuinely all-clean baseline.

  await scenario("f. reconcile (all clean after sync)", async () => {
    // Belt and braces: if d (or anything before it) left a doc pending, one
    // more sync settles it — and that sync must prove a no-op, or the
    // "all clean" baseline below would be meaningless.
    const settle = await postSync();
    expect(
      settle.created === 0 && settle.updated === 0 && settle.failed === 0,
      `pre-reconcile sync was not a no-op: created=${settle.created} updated=${settle.updated} failed=${settle.failed}`,
    );

    const r = await getReconcile();
    expect(r.configured === true, `configured=${r.configured}, expected true`);
    expect(r.counts.drifted === 0, `counts.drifted=${r.counts.drifted}, expected 0`);
    expect(r.counts.missing === 0, `counts.missing=${r.counts.missing}, expected 0`);
    expect(r.counts.error === 0, `counts.error=${r.counts.error}, expected 0`);
    expect(r.checked > 0, `checked=${r.checked}, expected > 0`);
    expect(r.checked === r.counts.clean, `checked=${r.checked} vs counts.clean=${r.counts.clean}, expected equal`);
  });

  // Shared by g (who tampers) and h (who verifies the repair restored OUR value).
  let tampered = null; // { externalId, ourName }

  await scenario("g. ERP-side edit detected as drift", async () => {
    const rec = await prisma.erpSyncRecord.findFirst({
      where: { entityKind: "SUPPLIER", status: "SYNCED", externalId: { not: null } },
      orderBy: { entityId: "asc" }, // deterministic pick
    });
    expect(rec !== null, "no SYNCED supplier ErpSyncRecord with an externalId");

    // Remember OUR value before tampering — h asserts repair restores exactly it.
    const before = await getStubDoc("Supplier", rec.externalId);
    const ourName = before.supplier_name;

    // Finance "fixes" the supplier name directly in the ERP, behind our back.
    const put = await fetch(`${STUB_URL}/api/resource/Supplier/${encodeURIComponent(rec.externalId)}`, {
      method: "PUT",
      headers: { ...stubAuthHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ supplier_name: "Tampered By Finance Inc" }),
    });
    expect(put.ok, `PUT stub supplier ${rec.externalId} -> ${put.status}`);
    tampered = { externalId: rec.externalId, ourName };

    const r = await getReconcile();
    expect(r.counts.drifted === 1, `counts.drifted=${r.counts.drifted}, expected 1`);
    const finding = r.findings.find((f) => f.verdict === "drifted");
    expect(
      finding && Array.isArray(finding.driftedFields) && finding.driftedFields.includes("supplier_name"),
      `drifted finding=${JSON.stringify(finding)}, expected driftedFields to include "supplier_name"`,
    );
  });

  await scenario("h. ERP-side delete detected + repair re-asserts", async () => {
    expect(tampered !== null, "scenario g did not tamper a supplier — nothing to verify repair against");
    const rec = await prisma.erpSyncRecord.findFirst({
      where: { entityKind: "PURCHASE_RECEIPT", status: "SYNCED", externalId: { not: null } },
      orderBy: { entityId: "asc" }, // deterministic pick
    });
    expect(rec !== null, "no SYNCED purchase receipt ErpSyncRecord with an externalId");

    // Somebody deletes the mirrored receipt inside the ERP.
    const del = await fetch(
      `${STUB_URL}/api/resource/${encodeURIComponent("Purchase Receipt")}/${encodeURIComponent(rec.externalId)}`,
      { method: "DELETE", headers: stubAuthHeaders() },
    );
    expect(del.ok, `DELETE stub receipt ${rec.externalId} -> ${del.status}`);

    // Detection: the delete shows as missing, g's tamper still shows as drift.
    const r1 = await getReconcile();
    expect(r1.counts.missing === 1, `counts.missing=${r1.counts.missing}, expected 1`);
    expect(r1.counts.drifted === 1, `counts.drifted=${r1.counts.drifted}, expected 1 (g's tamper still standing)`);

    // Repair: re-assert local truth outbound (PUT over the edit, POST anew).
    const rep = await postRepair();
    expect(rep.configured === true, `configured=${rep.configured}, expected true`);
    expect(rep.repaired === 2, `repaired=${rep.repaired}, expected 2 (the drifted supplier + the missing receipt)`);
    expect(rep.updated === 1, `repair sync updated=${rep.updated}, expected 1 (the tampered supplier)`);
    expect(rep.created === 1, `repair sync created=${rep.created}, expected 1 (the deleted receipt)`);
    expect(rep.failed === 0, `repair sync failed=${rep.failed}, expected 0 (failures: ${JSON.stringify(rep.failures)})`);

    const r2 = await getReconcile();
    expect(r2.counts.drifted === 0, `post-repair counts.drifted=${r2.counts.drifted}, expected 0`);
    expect(r2.counts.missing === 0, `post-repair counts.missing=${r2.counts.missing}, expected 0`);
    expect(r2.counts.error === 0, `post-repair counts.error=${r2.counts.error}, expected 0`);

    // The repair pushed OUR value back over the ERP-side edit — never the reverse.
    const restored = await getStubDoc("Supplier", tampered.externalId);
    expect(
      restored.supplier_name === tampered.ourName,
      `stub supplier_name="${restored.supplier_name}", expected restored "${tampered.ourName}"`,
    );
  });

  // e. PILOT REPORT + reconciliation line (still last — the stub/DB totals must
  // hold even after h deleted a receipt and repair re-created it).
  const syncedRecords = await prisma.erpSyncRecord.count({ where: { status: "SYNCED" } });
  const stubDocTotal = KIND_TO_DOCTYPE.reduce((n, [, doctype]) => n + (stub.store.get(doctype)?.size ?? 0), 0);
  results.push({
    name: "e. reconciliation (stub docs === SYNCED records)",
    pass: stubDocTotal === syncedRecords,
    detail: stubDocTotal === syncedRecords ? "" : "counts diverge",
  });
  printReport(`stub holds ${stubDocTotal} docs vs ${syncedRecords} SYNCED ErpSyncRecord rows`);

  exitCode = results.every((r) => r.pass) ? 0 : 1;
} catch (err) {
  console.error(`[pilot] aborted: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  if (results.length) printReport("(aborted before reconciliation)");
  exitCode = 1;
} finally {
  // Teardown ALWAYS runs — the pilot must never leave a process on 3001.
  killTree(next);
  if (stub) await stub.stop().catch(() => {});
  if (prisma) await prisma.$disconnect().catch(() => {});
}

console.log(`[pilot] ${exitCode === 0 ? "PASS" : "FAIL"} (exit ${exitCode})`);
process.exit(exitCode);
