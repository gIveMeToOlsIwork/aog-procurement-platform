/**
 * Simulated PartsBase-style network, skewed toward OEM-authorised stock: pricier
 * and a touch slower, but high reliability and new-condition with FAA tags. Gives
 * the scorer a meaningfully different trade-off from the ILS roster.
 */

import type { SupplierConnector } from "../connector.ts";
import type { SourcingRequest, SupplierQuote } from "../types.ts";
import type { SupplierKind } from "../../domain/types.ts";
import { makeOffer, seeded } from "../pricing.ts";

const ROSTER: { name: string; kind: SupplierKind }[] = [
  { name: "OEM Authorized Stock Co.", kind: "OEM" },
  { name: "Continental Aero Supply", kind: "DISTRIBUTOR" },
];

export class PartsBaseConnector implements SupplierConnector {
  readonly id = "partsbase";
  readonly source = "partsbase" as const;

  async quote(request: SourcingRequest): Promise<SupplierQuote[]> {
    const rnd = seeded(`${this.id}:${request.partNumber}`);
    return ROSTER.map((s) => {
      const reliability = round2(0.85 + rnd() * 0.13);
      const leadTimeHours = 10 + Math.floor(rnd() * 24);
      const offer = makeOffer(s.kind, reliability, leadTimeHours);
      return {
        sourceId: this.id,
        source: this.source,
        supplierName: s.name,
        supplierKind: s.kind,
        reliability,
        ...offer,
      };
    });
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
