/**
 * External marketplace connectors the sourcing service queries. Internal
 * suppliers are quoted separately by the app (they live in its database);
 * adding a network here makes it part of every RFQ.
 */

import type { SupplierConnector } from "./connector.ts";
import { IlsNetworkConnector } from "./connectors/ils-network.ts";
import { PartsBaseConnector } from "./connectors/partsbase.ts";

export const DEFAULT_SUPPLIER_CONNECTORS: readonly SupplierConnector[] = [
  new IlsNetworkConnector(),
  new PartsBaseConnector(),
];
