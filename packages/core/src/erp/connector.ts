/**
 * An ErpConnector is the pluggable seam to one adopted ERP — ERPNext today,
 * any other system-of-record tomorrow — exactly the way SupplierConnector
 * abstracts a quote source and FulfillmentProvider abstracts a delivery mode.
 * The sync engine (see sync.ts) plans and orders the work; a connector only
 * needs to answer "are you reachable?" and "push this one document".
 */

import type { ErpDoc, ErpPushResult, ErpSyncState } from "./types.ts";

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
