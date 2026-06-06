/**
 * Simulated ILS-style AOG parts network. In reality this would query an external
 * marketplace API; here it returns deterministic quotes from a roster of
 * broker/distributor sellers so the sourcing flow has external candidates to
 * rank against internal suppliers.
 */

import type { SupplierConnector } from "../connector.ts";
import type { SourcingRequest, SupplierQuote } from "../types.ts";
import type { SupplierKind } from "../../domain/types.ts";
import { makeOffer, seeded } from "../pricing.ts";

const ROSTER: { name: string; kind: SupplierKind }[] = [
  { name: "AeroBroker Exchange", kind: "BROKER" },
  { name: "Skyline Parts Distribution", kind: "DISTRIBUTOR" },
];

export class IlsNetworkConnector implements SupplierConnector {
  readonly id = "ils-network";
  readonly source = "ils_network" as const;

  async quote(request: SourcingRequest): Promise<SupplierQuote[]> {
    const rnd = seeded(`${this.id}:${request.partNumber}`);
    return ROSTER.map((s) => {
      const reliability = round2(0.7 + rnd() * 0.25);
      const leadTimeHours = 6 + Math.floor(rnd() * 18);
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
