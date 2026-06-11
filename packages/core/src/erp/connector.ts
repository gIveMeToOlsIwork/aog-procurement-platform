/**
 * An ErpConnector is the pluggable seam to one adopted ERP — ERPNext today,
 * any other system-of-record tomorrow — exactly the way SupplierConnector
 * abstracts a quote source and FulfillmentProvider abstracts a delivery mode.
 * The sync engine (see sync.ts) plans and orders the work; a connector only
 * needs to answer "are you reachable?" and "push this one document".
 */

import type { ErpDoc, ErpDocKind, ErpFetchResult, ErpPushResult, ErpSyncState } from "./types.ts";

export interface ErpConnector {
  readonly id: string;
  ping(): Promise<boolean>;
  /**
   * Push one document. `existing` carries what we already know from a prior
   * sync (ERP-side id + last pushed hash) so the connector can update in
   * place rather than create a duplicate. Implementations must never throw —
   * failures come back as a `status: "failed"` result.
   */
  push(doc: ErpDoc, existing?: ErpSyncState): Promise<ErpPushResult>;
}

/**
 * Optional read-back capability for reconciliation (see reconcile.ts). Kept
 * separate from ErpConnector so the outbound contract stays untouched: a
 * connector that can only push is still a complete connector, and the
 * reconciler asks isErpReader() before trying to read anything back.
 */
export interface ErpReader {
  /** Read one document back from the ERP by its ERP-side id. Never throws. */
  fetchDoc(kind: ErpDocKind, externalId: string): Promise<ErpFetchResult>;
}

/**
 * Duck-type check: does this connector also know how to read documents back?
 * Structural rather than nominal (no brand field) so any object with a
 * fetchDoc function qualifies — including test fakes and third-party
 * connectors we never see the class of.
 */
export function isErpReader(c: unknown): c is ErpReader {
  return (
    typeof c === "object" &&
    c !== null &&
    typeof (c as { fetchDoc?: unknown }).fetchDoc === "function"
  );
}
