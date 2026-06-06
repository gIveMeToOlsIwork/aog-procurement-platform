/**
 * A SupplierConnector is a source of quotes — an internal supplier list, or an
 * external AOG parts network (ILS, PartsBase, etc.). The sourcing service fans a
 * request out to every connector and merges the results, exactly the way the
 * logistics router fans out to fulfillment providers.
 */

import type { SourcingRequest, SupplierQuote } from "./types.ts";

export interface SupplierConnector {
  readonly id: string;
  readonly source: SupplierQuote["source"];
  quote(request: SourcingRequest): Promise<SupplierQuote[]>;
}

/** Fan out to every connector and merge their quotes. */
export async function gatherQuotes(
  connectors: readonly SupplierConnector[],
  request: SourcingRequest,
): Promise<SupplierQuote[]> {
  const batches = await Promise.all(connectors.map((c) => c.quote(request)));
  return batches.flat();
}
