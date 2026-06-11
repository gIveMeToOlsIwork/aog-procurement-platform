/**
 * ERP system-of-record types (Phase 4). Our platform stays the *operational*
 * system for time-critical AOG work — quoting, dispatch, custody — while an
 * adopted ERP (e.g. ERPNext) is the financial/system-of-record mirror. Sync is
 * outbound only: we push normalised documents, we never read state back into
 * the operational flow. These types are the wire-neutral shapes the sync
 * planner and every ErpConnector agree on, the way SupplierQuote normalises
 * every sourcing feed into one rankable shape.
 */

import type { CertType, ConditionCode, Priority, SupplierKind } from "../domain/types.ts";

export type ErpDocKind = "supplier" | "item" | "purchase_order" | "purchase_receipt";

export interface ErpSupplierDoc {
  kind: "supplier";
  localId: string;
  name: string;
  supplierKind: SupplierKind;
}

export interface ErpItemDoc {
  kind: "item";
  localId: string;
  partNumber: string;
  description: string;
  manufacturer: string;
  serialized: boolean;
}

export interface ErpPurchaseOrderLine {
  partNumber: string;
  quantity: number;
  unitPrice: number;
}

export interface ErpPurchaseOrderDoc {
  kind: "purchase_order";
  localId: string;
  supplierLocalId: string;
  /**
   * Local ids of the item (part) documents this PO's lines reference. The ERP
   * links PO lines to Items, so a failed Item push must gate the PO the same
   * way a failed Supplier push does (see runSync's dependency containment).
   */
  itemLocalIds: string[];
  lines: ErpPurchaseOrderLine[];
  totalPrice: number;
  raisedAt: string; // ISO datetime
  priority: Priority;
}

export interface ErpPurchaseReceiptDoc {
  kind: "purchase_receipt";
  localId: string;
  purchaseOrderLocalId: string;
  receivedAt: string; // ISO datetime
  condition: ConditionCode;
  certType: CertType;
  certRef: string;
}

export type ErpDoc = ErpSupplierDoc | ErpItemDoc | ErpPurchaseOrderDoc | ErpPurchaseReceiptDoc;

/** Outcome of pushing one document — never a throw, always a result row. */
export interface ErpPushResult {
  localId: string;
  kind: ErpDocKind;
  status: "created" | "updated" | "skipped" | "failed";
  externalId?: string;
  error?: string;
}

/**
 * What we remember about a previously-synced document: the ERP-side identity
 * and the content hash it was pushed with. The hash is how we detect change
 * without diffing fields; the externalId is how we update instead of duplicate.
 */
export interface ErpSyncState {
  externalId?: string;
  docHash: string;
}

/**
 * Outcome of reading one document back from the ERP (see ErpReader). This is
 * the *only* inbound direction we have, and it exists purely for
 * reconciliation — "does the ERP still hold what we pushed?" — never to feed
 * ERP state into the operational flow. Like ErpPushResult, a read never
 * throws: every failure mode is a result variant.
 */
export type ErpFetchResult =
  | { status: "found"; payload: Record<string, unknown> }
  | { status: "missing" }
  | { status: "error"; error: string };
