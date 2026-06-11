#!/usr/bin/env node
/**
 * Frappe/ERPNext-shaped stub server for the ERP pilot harness.
 *
 * Speaks exactly the HTTP contract ERPNextConnector
 * (packages/core/src/erp/connectors/erpnext.ts) relies on:
 *
 *   - every /api/* request requires `Authorization: token <key>:<secret>`
 *     (else 401 {exc_type:"AuthenticationError"});
 *   - GET  /api/method/ping                      -> 200 {message:"pong"}
 *   - POST /api/resource/<DocType>               -> 200 {data:{...payload,name}}
 *   - PUT  /api/resource/<DocType>/<name>        -> 200 {data:merged doc}
 *   - GET  /api/resource/<DocType>               -> 200 {data:[{name},...]}
 *   - GET  /api/resource/<DocType>/<name>        -> 200 {data:doc}
 *   - DELETE /api/resource/<DocType>/<name>      -> 200 {message:"ok"} | 404
 *
 * Naming follows Frappe conventions per DocType: Suppliers are named by their
 * supplier_name, Items by item_code, Purchase Orders / Purchase Receipts get
 * series names (PUR-ORD-2026-NNNNN / MAT-PRE-2026-NNNNN), anything else a
 * generic <DOCTYPE>-NNNNN. Duplicate natural keys (Supplier name, Item
 * item_code) bounce with 409 {exc_type:"DuplicateEntryError"}. A Purchase
 * Order referencing an Item the stub has never seen bounces with 417
 * {exc_type:"LinkValidationError"} — that is what proves the sync engine's
 * dependency ordering (items before POs) actually matters.
 *
 * HARNESS-ONLY EXTENSIONS (NOT part of Frappe, never hit by the connector):
 *   - POST /pilot/fail-next {count}  -> the next <count> POST/PUT writes under
 *     /api/resource return 503 {exc_type:"PilotInjectedError"} (no auth needed)
 *   - GET  /pilot/state              -> {failNext, docCounts}
 *
 * Usage:
 *   import { startStub } from "./stub-server.mjs";
 *   const stub = await startStub({ port: 18080, apiKey, apiSecret });
 *   ... stub.store (Map<doctype, Map<name, doc>>) ... await stub.stop();
 *
 * or standalone:
 *   node scripts/erp-pilot/stub-server.mjs --port 18080 [--api-key k --api-secret s]
 *
 * Plain node:http, zero dependencies.
 */

import http from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Frappe name series per DocType (year fixed — determinism over realism). */
const SERIES = {
  "Purchase Order": (seq) => `PUR-ORD-2026-${seq}`,
  "Purchase Receipt": (seq) => `MAT-PRE-2026-${seq}`,
};

/** DocTypes named by a natural key in the payload, like real Frappe. */
const NATURAL_KEY = {
  Supplier: "supplier_name",
  Item: "item_code",
};

export function startStub({ port = 18080, host = "127.0.0.1", apiKey = "pilot-key", apiSecret = "pilot-secret" } = {}) {
  /** doctype -> Map<name, doc> */
  const store = new Map();
  /** doctype -> last series number (for series-named DocTypes). */
  const counters = new Map();
  /** Pilot failure injection: how many upcoming /api/resource writes 503. */
  const pilot = { failNext: 0 };

  const docsOf = (doctype) => {
    if (!store.has(doctype)) store.set(doctype, new Map());
    return store.get(doctype);
  };

  const nextName = (doctype) => {
    const n = (counters.get(doctype) ?? 0) + 1;
    counters.set(doctype, n);
    const seq = String(n).padStart(5, "0");
    const series = SERIES[doctype];
    if (series) return series(seq);
    return `${doctype.toUpperCase().replace(/[^A-Z0-9]+/g, "-")}-${seq}`;
  };

  /** Frappe rejects a PO whose lines link to an Item it has never seen. */
  const linkError = (doctype, payload) => {
    if (doctype !== "Purchase Order") return null;
    const items = Array.isArray(payload.items) ? payload.items : [];
    for (const line of items) {
      const code = line && typeof line === "object" ? line.item_code : undefined;
      if (code !== undefined && !docsOf("Item").has(String(code))) {
        return { exc_type: "LinkValidationError", exception: `Could not find Item: ${code}` };
      }
    }
    return null;
  };

  const send = (req, res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
    console.log(`[stub] ${req.method} ${req.url} -> ${status}`);
  };

  const readJson = (req) =>
    new Promise((resolveBody) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
        } catch {
          resolveBody(null); // malformed JSON
        }
      });
      req.on("error", () => resolveBody(null));
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    // URL-decode each path segment (the connector encodes "Purchase Order").
    const segs = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

    // ---- /pilot/* — harness-only control plane, NOT Frappe, no auth --------
    if (segs[0] === "pilot") {
      if (req.method === "POST" && segs[1] === "fail-next") {
        const body = await readJson(req);
        pilot.failNext = Math.max(0, Number(body?.count) || 0);
        return send(req, res, 200, { failNext: pilot.failNext });
      }
      if (req.method === "GET" && segs[1] === "state") {
        const docCounts = {};
        for (const [doctype, docs] of store) docCounts[doctype] = docs.size;
        return send(req, res, 200, { failNext: pilot.failNext, docCounts });
      }
      return send(req, res, 404, { error: "unknown pilot endpoint" });
    }

    // ---- everything /api/* requires Frappe token auth ----------------------
    if (segs[0] === "api") {
      if (req.headers.authorization !== `token ${apiKey}:${apiSecret}`) {
        return send(req, res, 401, { exc_type: "AuthenticationError" });
      }

      // GET /api/method/ping — Frappe's liveness endpoint.
      if (req.method === "GET" && segs[1] === "method" && segs[2] === "ping") {
        return send(req, res, 200, { message: "pong" });
      }

      if (segs[1] === "resource" && segs[2]) {
        const doctype = segs[2];
        const name = segs[3];
        const docs = docsOf(doctype);

        // GET /api/resource/<DocType> — list of names (reconciliation).
        if (req.method === "GET" && name === undefined) {
          return send(req, res, 200, { data: [...docs.keys()].map((n) => ({ name: n })) });
        }

        // GET /api/resource/<DocType>/<name> — full doc (inspection).
        if (req.method === "GET") {
          const doc = docs.get(name);
          if (!doc) return send(req, res, 404, { exc_type: "DoesNotExistError" });
          return send(req, res, 200, { data: doc });
        }

        // DELETE /api/resource/<DocType>/<name> — hard delete, like Frappe's
        // doc deletion. Lets the pilot simulate an ERP-side delete so the
        // reconciliation scenarios have a "missing" verdict to detect.
        if (req.method === "DELETE" && name !== undefined) {
          if (!docs.delete(name)) return send(req, res, 404, { exc_type: "DoesNotExistError" });
          return send(req, res, 200, { message: "ok" });
        }

        // Writes: injected failures fire before any real handling.
        if (req.method === "POST" || req.method === "PUT") {
          if (pilot.failNext > 0) {
            pilot.failNext -= 1;
            return send(req, res, 503, {
              exc_type: "PilotInjectedError",
              exception: "Injected failure via /pilot/fail-next",
            });
          }

          const payload = await readJson(req);
          if (payload === null || typeof payload !== "object") {
            return send(req, res, 400, { exc_type: "ValidationError", exception: "Invalid JSON body" });
          }

          // POST /api/resource/<DocType> — create.
          if (req.method === "POST" && name === undefined) {
            const link = linkError(doctype, payload);
            if (link) return send(req, res, 417, link);
            const keyField = NATURAL_KEY[doctype];
            let newName;
            if (keyField) {
              const natural = payload[keyField];
              if (typeof natural !== "string" || natural.length === 0) {
                return send(req, res, 417, { exc_type: "MandatoryError", exception: `${keyField} is required` });
              }
              if (docs.has(natural)) {
                return send(req, res, 409, { exc_type: "DuplicateEntryError", exception: `${doctype} ${natural} already exists` });
              }
              newName = natural;
            } else {
              newName = nextName(doctype);
            }
            const doc = { ...payload, name: newName };
            docs.set(newName, doc);
            return send(req, res, 200, { data: doc });
          }

          // PUT /api/resource/<DocType>/<name> — merge-update.
          if (req.method === "PUT" && name !== undefined) {
            const existing = docs.get(name);
            if (!existing) return send(req, res, 404, { exc_type: "DoesNotExistError" });
            const link = linkError(doctype, payload);
            if (link) return send(req, res, 417, link);
            const merged = { ...existing, ...payload, name }; // name is immutable
            docs.set(name, merged);
            return send(req, res, 200, { data: merged });
          }
        }
      }

      return send(req, res, 404, { exc_type: "DoesNotExistError" });
    }

    return send(req, res, 404, { error: "not found" });
  });

  return new Promise((resolveStub, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      console.log(`[stub] ERPNext stub listening on http://${host}:${port}`);
      resolveStub({
        store,
        stop: () =>
          new Promise((resolveClose) => {
            // closeAllConnections: don't let a keep-alive socket hold the
            // process open after the pilot finishes.
            server.closeAllConnections?.();
            server.close(() => resolveClose());
          }),
      });
    });
  });
}

// ---- standalone: node scripts/erp-pilot/stub-server.mjs --port 18080 --------
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const flag = (nameOf, fallback) => {
    const i = argv.indexOf(nameOf);
    return i !== -1 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  const port = Number(flag("--port", "18080"));
  const apiKey = flag("--api-key", "pilot-key");
  const apiSecret = flag("--api-secret", "pilot-secret");
  startStub({ port, apiKey, apiSecret })
    .then(() => console.log(`[stub] auth: Authorization: token ${apiKey}:${apiSecret} — Ctrl+C to stop`))
    .catch((err) => {
      console.error(`[stub] failed to start: ${err.message}`);
      process.exit(1);
    });
}
