/**
 * Sourcing layer types (Phase 2). Where the dispatch layer answers "how does the
 * part get there?", the sourcing layer answers "who has the part, and on what
 * terms?" — quotes from internal suppliers *and* external AOG parts networks,
 * normalised into one shape so they can be scored against each other.
 */

import type { CertType, ConditionCode, SupplierKind } from "../domain/types.ts";

/** Where a quote came from — an internal supplier or a named marketplace feed. */
export type QuoteSource = "internal" | "ils_network" | "partsbase";

export interface SourcingRequest {
  partNumber: string;
  quantity: number;
  neededBy: Date;
}

/** The minimum a quote must expose to be ranked (see scoring.ts). */
export interface RankableQuote {
  unitPrice: number;
  leadTimeHours: number;
  reliability: number; // 0..1
  condition: ConditionCode;
}

/** A normalised quote from any source. */
export interface SupplierQuote extends RankableQuote {
  sourceId: string; // connector id
  source: QuoteSource;
  supplierName: string;
  supplierKind: SupplierKind;
  certOffered?: CertType;
}
