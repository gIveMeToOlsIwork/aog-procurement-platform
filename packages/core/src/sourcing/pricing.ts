/**
 * One pricing model shared by internal suppliers and the simulated marketplace
 * connectors, so every quote is generated the same way. Real connectors would
 * replace this with the live price/condition/cert returned by the network.
 */

import type { CertType, ConditionCode, SupplierKind } from "../domain/types.ts";

export interface Offer {
  unitPrice: number;
  condition: ConditionCode;
  certOffered: CertType;
  leadTimeHours: number;
}

const BASE_PRICE: Record<SupplierKind, number> = {
  OEM: 4200,
  DISTRIBUTOR: 3600,
  BROKER: 3100,
};

/** Build an offer from a seller's kind, reliability and lead time. */
export function makeOffer(kind: SupplierKind, reliability: number, leadTimeHours: number): Offer {
  const unitPrice = Math.round(BASE_PRICE[kind] * (0.85 + reliability * 0.3));
  const condition: ConditionCode = kind === "BROKER" ? "SV" : "NEW";
  const certOffered: CertType =
    kind === "OEM" ? "FAA_8130_3" : kind === "BROKER" ? "EASA_FORM_1" : "FAA_8130_3";
  return { unitPrice, condition, certOffered, leadTimeHours };
}

/**
 * Small deterministic PRNG seeded by a string, so a given part number always
 * yields the same simulated marketplace quotes (stable demos + tests).
 */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
