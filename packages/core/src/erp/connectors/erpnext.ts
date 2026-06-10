/**
 * ERPNext connector — the first concrete ErpConnector, talking the Frappe
 * REST API. ERPNext is the reference "adopted ERP": open-source, has native
 * Supplier / Item / Purchase Order / Purchase Receipt DocTypes, and a uniform
 * resource API (`/api/resource/<DocType>`), so the mapping stays mechanical.
 *
 * Mapping caveats (deliberate, documented so the ERP side knows what to add):
 *
 *  - push() receives only OUR document, so cross-references use our localId
 *    convention in custom fields (`aog_supplier_local_id`,
 *    `aog_purchase_order_local_id`) rather than ERPNext-side names. The ERP
 *    is the financial mirror, not the operational source, so reconciling
 *    these to native Link fields is an ERP-side concern (a server script or
 *    a follow-up enrichment pass keyed on the custom field).
 *  - Aviation-specific receipt facts (condition code, cert type/ref) have no
 *    native ERPNext home; they ride in `aog_*` custom fields too. They are
 *    load-bearing for airworthiness, so they must mirror verbatim, not be
 *    squeezed into the closest stock field.
 *  - `supplier_type` carries our SupplierKind (OEM/DISTRIBUTOR/BROKER); stock
 *    ERPNext expects Company/Individual there, so the adopting instance needs
 *    those options added (or the value moved to supplier_group).
 *  - PO line `rate` is derived (totalPrice / quantity), so ERPNext's own
 *    rate×qty total can drift from `grand_total` by sub-cent fractions on
 *    non-divisible totals; the submitted grand_total is the authoritative
 *    local figure.
 *
 * Like the Phase-3 autonomy providers, this stays designed-but-inert until
 * explicitly enabled: erpConnectorFromEnv() returns null unless all three
 * ERPNEXT_* variables are present.
 */

import type { ErpConnector } from "../connector.ts";
import type { ErpDoc, ErpPushResult, ErpSyncState } from "../types.ts";

export interface ERPNextConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

/** Our doc kinds → ERPNext DocType names (URL-encoded when used in paths). */
const DOCTYPE: Record<ErpDoc["kind"], string> = {
  supplier: "Supplier",
  item: "Item",
  purchase_order: "Purchase Order",
  purchase_receipt: "Purchase Receipt",
};

/**
 * Map one of our documents to an ERPNext resource payload. Pure and exported
 * so tests (and the ERP side, reading this as the de-facto field contract)
 * can assert the mapping without any HTTP.
 */
export function toErpNextPayload(doc: ErpDoc): Record<string, unknown> {
  switch (doc.kind) {
    case "supplier":
      return {
        supplier_name: doc.name,
        supplier_type: doc.supplierKind, // caveat: non-stock options, see header
        aog_local_id: doc.localId,
      };
    case "item":
      return {
        item_code: doc.partNumber,
        item_name: doc.description,
        description: doc.description,
        brand: doc.manufacturer,
        has_serial_no: doc.serialized ? 1 : 0, // Frappe checkboxes are 0/1
        aog_local_id: doc.localId,
      };
    case "purchase_order":
      return {
        aog_local_id: doc.localId,
        // Cross-reference by OUR id — see mapping caveats in the header.
        aog_supplier_local_id: doc.supplierLocalId,
        aog_priority: doc.priority,
        // ERPNext dates are date-only strings; raisedAt is an ISO datetime.
        transaction_date: doc.raisedAt.slice(0, 10),
        schedule_date: doc.raisedAt.slice(0, 10),
        grand_total: doc.totalPrice,
        items: doc.lines.map((line) => ({
          item_code: line.partNumber,
          qty: line.quantity,
          rate: line.unitPrice,
        })),
      };
    case "purchase_receipt":
      return {
        aog_local_id: doc.localId,
        aog_purchase_order_local_id: doc.purchaseOrderLocalId,
        posting_date: doc.receivedAt.slice(0, 10),
        // Airworthiness facts — verbatim custom fields, never approximated.
        aog_condition: doc.condition,
        aog_cert_type: doc.certType,
        aog_cert_ref: doc.certRef,
      };
  }
}

export class ERPNextConnector implements ErpConnector {
  readonly id = "erpnext";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ERPNextConfig) {
    // Tolerate a trailing slash in config so URLs never double up.
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `token ${this.apiKey}:${this.apiSecret}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  /** Frappe's built-in liveness endpoint; unreachable/non-2xx → false. */
  async ping(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/method/ping`, {
        method: "GET",
        headers: this.headers(),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Create or update one document. With a known externalId we PUT the
   * existing resource (idempotent update); otherwise we POST a new one and
   * learn the externalId from the response's `data.name` — Frappe's primary
   * key for every document. Never throws: every failure is a result row.
   */
  async push(doc: ErpDoc, existing?: ErpSyncState): Promise<ErpPushResult> {
    const docType = encodeURIComponent(DOCTYPE[doc.kind]);
    const update = existing?.externalId !== undefined;
    const url = update
      ? `${this.baseUrl}/api/resource/${docType}/${encodeURIComponent(existing!.externalId!)}`
      : `${this.baseUrl}/api/resource/${docType}`;

    try {
      const res = await this.fetchImpl(url, {
        method: update ? "PUT" : "POST",
        headers: this.headers(),
        body: JSON.stringify(toErpNextPayload(doc)),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return {
          localId: doc.localId,
          kind: doc.kind,
          status: "failed",
          error: `${res.status} ${excerpt(body)}`,
        };
      }

      const json = (await res.json().catch(() => ({}))) as { data?: { name?: string } };
      const externalId = json.data?.name ?? existing?.externalId;
      if (externalId === undefined) {
        // A 2xx create whose body carries no `data.name` would leave us with
        // a document in the ERP and no identity for it — every later run
        // would POST a duplicate. Surface it as a failure needing a human.
        return {
          localId: doc.localId,
          kind: doc.kind,
          status: "failed",
          error: "created in ERP but response carried no data.name — manual reconciliation required",
        };
      }
      return {
        localId: doc.localId,
        kind: doc.kind,
        status: update ? "updated" : "created",
        externalId,
      };
    } catch (err) {
      return {
        localId: doc.localId,
        kind: doc.kind,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/** Keep error strings log-friendly — ERPNext error bodies can be huge HTML. */
function excerpt(body: string, max = 200): string {
  const trimmed = body.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}…`;
}

/**
 * The enablement gate, mirroring Phase-3 regulatory gating: ERP sync stays
 * designed-but-inert until the adopting deployment provides credentials.
 * Returns null (no connector, sync disabled) unless all three variables are
 * present and non-empty.
 */
export function erpConnectorFromEnv(env: Record<string, string | undefined>): ErpConnector | null {
  const baseUrl = env.ERPNEXT_URL;
  const apiKey = env.ERPNEXT_API_KEY;
  const apiSecret = env.ERPNEXT_API_SECRET;
  if (!baseUrl || !apiKey || !apiSecret) return null;
  return new ERPNextConnector({ baseUrl, apiKey, apiSecret });
}
