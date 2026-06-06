/**
 * Inventory & predictive-stocking types (Phase 4 — generalize beyond AOG).
 *
 * Phases 0–3 answer "an aircraft is grounded *now* — find the part and move it".
 * Phase 4 asks the cheaper question: "what should already be on the shelf so the
 * AOG never happens?" That turns logistics from reactive (expedite an AOG part)
 * into predictive (hold the right stock at the right base) — and, when one base
 * is short while another is long, rebalance between them before buying new.
 *
 * Everything here is per (part, base): stock lives somewhere, demand happens
 * somewhere, and lead time is supplier-specific. Kept framework-agnostic and
 * deterministic, like the rest of `packages/core`.
 */

/** A physical stock position for one part at one base. */
export interface StockPosition {
  partNumber: string;
  baseId: string;
  /** Units physically on the shelf and serviceable. */
  onHand: number;
  /** Units already on a PO / inbound dispatch — count toward cover, not yet arrived. */
  onOrder?: number;
}

/**
 * Observed demand for a part at a base. Mean and standard deviation are per day;
 * a part that fails unpredictably has a high `stdDevPerDay`, which is exactly
 * what safety stock exists to absorb.
 */
export interface DemandProfile {
  partNumber: string;
  baseId: string;
  /** Mean units consumed per day. */
  meanPerDay: number;
  /** Day-to-day standard deviation of demand (volatility). */
  stdDevPerDay: number;
}

/** Replenishment economics for a part from its preferred supplier. */
export interface ReplenishmentParams {
  partNumber: string;
  /** Supplier lead time in days — the window safety stock must cover. */
  leadTimeDays: number;
  /**
   * Target cycle-service level (0..1): the probability of NOT stocking out
   * during a lead time. Grounding parts run hotter (e.g. 0.98) than consumables.
   */
  serviceLevel: number;
  /** Fixed cost of placing one replenishment order (for the EOQ batch size). */
  orderCost?: number;
  /** Annual holding cost per unit (for the EOQ batch size). */
  holdingCostPerYear?: number;
}
