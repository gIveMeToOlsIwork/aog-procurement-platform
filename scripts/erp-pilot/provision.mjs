#!/usr/bin/env node
/**
 * Provision a REAL ERPNext instance for the outbound mirror.
 *
 * The connector (packages/core/src/erp/connectors/erpnext.ts) writes `aog_*`
 * custom fields that a stock ERPNext does not have, and a `supplier_type`
 * value set (OEM/DISTRIBUTOR/BROKER) that stock ERPNext's Select field does
 * not accept. This script makes a live instance ready for both:
 *
 *   1. Creates one Custom Field document per missing `aog_*` field, on the
 *      correct DocType (Supplier / Item / Purchase Order / Purchase Receipt).
 *      All are `Data` fields, read-only — they are our foreign bookkeeping,
 *      humans should never edit them in the ERP.
 *   2. Widens Supplier.supplier_type's options via a Property Setter so our
 *      values are accepted alongside the stock ones.
 *
 * Requirements: ERPNEXT_URL / ERPNEXT_API_KEY / ERPNEXT_API_SECRET in the
 * environment, and the API key pair must belong to a user with permissions to
 * create Custom Field and Property Setter documents (System Manager or
 * equivalent — ordinary desk users cannot customise DocTypes).
 *
 * Safe to re-run: every step checks for the document first (Frappe names
 * custom fields `<DocType>-<fieldname>` and property setters
 * `<DocType>-<fieldname>-<property>`) and only POSTs when absent.
 *
 * Usage:
 *   node scripts/erp-pilot/provision.mjs            # provision for real
 *   node scripts/erp-pilot/provision.mjs --dry-run  # print the plan, write nothing
 */

const DRY_RUN = process.argv.includes("--dry-run");

/**
 * Every custom field the connector's payload mapping writes
 * (see toErpNextPayload in packages/core/src/erp/connectors/erpnext.ts).
 * All Data + read_only: foreign identifiers and verbatim airworthiness facts.
 */
const CUSTOM_FIELDS = [
  // Our localId rides on every mirrored DocType.
  { dt: "Supplier", fieldname: "aog_local_id", label: "AOG Local ID" },
  { dt: "Item", fieldname: "aog_local_id", label: "AOG Local ID" },
  { dt: "Purchase Order", fieldname: "aog_local_id", label: "AOG Local ID" },
  { dt: "Purchase Receipt", fieldname: "aog_local_id", label: "AOG Local ID" },
  // Cross-references by OUR ids (the ERP reconciles these to Links if it wants).
  { dt: "Purchase Order", fieldname: "aog_supplier_local_id", label: "AOG Supplier Local ID" },
  { dt: "Purchase Order", fieldname: "aog_priority", label: "AOG Priority" },
  { dt: "Purchase Receipt", fieldname: "aog_purchase_order_local_id", label: "AOG Purchase Order Local ID" },
  // Airworthiness facts — mirrored verbatim, load-bearing, never approximated.
  { dt: "Purchase Receipt", fieldname: "aog_condition", label: "AOG Condition Code" },
  { dt: "Purchase Receipt", fieldname: "aog_cert_type", label: "AOG Certificate Type" },
  { dt: "Purchase Receipt", fieldname: "aog_cert_ref", label: "AOG Certificate Reference" },
];

/** Stock options plus our SupplierKind values — keep stock ones so existing data stays valid. */
const SUPPLIER_TYPE_OPTIONS = ["Company", "Individual", "Partnership", "OEM", "DISTRIBUTOR", "BROKER"].join("\n");

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

const baseUrl = (process.env.ERPNEXT_URL ?? "").replace(/\/+$/, "");
const apiKey = process.env.ERPNEXT_API_KEY ?? "";
const apiSecret = process.env.ERPNEXT_API_SECRET ?? "";

if (!baseUrl || !apiKey || !apiSecret) {
  fail(
    "ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET must all be set.\n" +
      "Create an API key pair in ERPNext (user menu → My Settings → API Access,\n" +
      "for a user with System Manager-level permissions), then re-run:\n" +
      "  ERPNEXT_URL=https://erp.example.com ERPNEXT_API_KEY=... ERPNEXT_API_SECRET=... \\\n" +
      "  node scripts/erp-pilot/provision.mjs",
  );
}

const HEADERS = {
  Authorization: `token ${apiKey}:${apiSecret}`,
  "Content-Type": "application/json",
  Accept: "application/json",
};

/** fetch that never throws — returns { ok, status, json } or { ok: false, error }. */
async function request(method, path, body) {
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON body (HTML error pages) — status is enough */
    }
    return { ok: res.ok, status: res.status, json };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}


/**
 * Human-readable failure detail: status plus an excerpt of the Frappe error
 * body (exc_type / exception / _server_messages) — exactly what you need to
 * debug a PermissionError without re-running with curl.
 */
function errDetail(res) {
  const base = res.error ?? `HTTP ${res.status}`;
  if (!res.json) return base;
  const body = JSON.stringify(res.json);
  return body.length > 220 ? `${base} — ${body.slice(0, 220)}…` : `${base} — ${body}`;
}

/** GET a resource by name: "exists" | "absent" | "error". */
async function exists(doctype, name) {
  const res = await request("GET", `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`);
  if (res.ok) return { state: "exists" };
  if (res.status === 404) return { state: "absent" };
  return { state: "error", detail: errDetail(res) };
}

async function main() {
  console.log(`ERPNext provisioning — ${baseUrl}${DRY_RUN ? " (dry run)" : ""}`);

  // 1. Liveness + auth check before touching anything.
  const ping = await request("GET", "/api/method/ping");
  if (!ping.ok) {
    const why =
      ping.status === 401 || ping.status === 403
        ? `authentication rejected (HTTP ${ping.status}) — check ERPNEXT_API_KEY/ERPNEXT_API_SECRET`
        : ping.status === 0
          ? `unreachable — ${ping.error}`
          : `unexpected HTTP ${ping.status}`;
    fail(`cannot reach ${baseUrl}/api/method/ping: ${why}`);
  }
  console.log("ping: ok");

  let failed = 0;

  // 2. Custom fields, one Custom Field document each, idempotently.
  for (const field of CUSTOM_FIELDS) {
    const name = `${field.dt}-${field.fieldname}`; // Frappe's Custom Field naming
    const label = `custom field ${name}`;

    if (DRY_RUN) {
      console.log(`plan: ensure ${label} ("${field.label}", Data, read only)`);
      continue;
    }

    const check = await exists("Custom Field", name);
    if (check.state === "exists") {
      console.log(`exists: ${label}`);
      continue;
    }
    if (check.state === "error") {
      console.error(`failed: ${label} — existence check: ${check.detail}`);
      failed += 1;
      continue;
    }

    const res = await request("POST", "/api/resource/Custom Field", {
      dt: field.dt,
      fieldname: field.fieldname,
      label: field.label,
      fieldtype: "Data",
      read_only: 1,
    });
    if (res.ok) {
      console.log(`created: ${label}`);
    } else {
      console.error(`failed: ${label} — ${errDetail(res)}`);
      failed += 1;
    }
  }

  // 3. Supplier.supplier_type options, via one Property Setter, idempotently.
  const setterName = "Supplier-supplier_type-options";
  if (DRY_RUN) {
    console.log(
      `plan: ensure property setter ${setterName} (options → ${SUPPLIER_TYPE_OPTIONS.split("\n").join(" | ")})`,
    );
  } else {
    const check = await exists("Property Setter", setterName);
    if (check.state === "exists") {
      console.log(`exists: property setter ${setterName}`);
    } else if (check.state === "error") {
      console.error(`failed: property setter ${setterName} — existence check: ${check.detail}`);
      failed += 1;
    } else {
      const res = await request("POST", "/api/resource/Property Setter", {
        doctype_or_field: "DocField",
        doc_type: "Supplier",
        field_name: "supplier_type",
        property: "options",
        property_type: "Text",
        value: SUPPLIER_TYPE_OPTIONS,
      });
      if (res.ok) {
        console.log(`created: property setter ${setterName}`);
      } else {
        console.error(`failed: property setter ${setterName} — ${errDetail(res)}`);
        failed += 1;
      }
    }
  }

  if (failed > 0) {
    console.error(`done with ${failed} failure(s) — re-run after fixing; already-created steps will be skipped.`);
    process.exit(1);
  }
  console.log(DRY_RUN ? "dry run complete — nothing written." : "done — instance is ready for the mirror.");
}

main();
