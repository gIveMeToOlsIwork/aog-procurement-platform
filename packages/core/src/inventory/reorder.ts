/**
 * Reorder-point planning — the "prevent the AOG" core of Phase 4.
 *
 * A stockout of a grounding part *is* a future AOG. So the cheapest dispatch is
 * the one you never make: hold enough stock that demand during the supplier's
 * lead time is covered to a target service level. Classic (s, S)-style logic,
 * stated in aviation terms:
 *
 *   reorderPoint (s) = mean demand over lead time + safety stock
 *   safetyStock      = z(serviceLevel) · σ_daily · √leadTimeDays
 *   orderUpTo  (S)   = reorderPoint + batch (EOQ when costs are known, else lead-time demand)
 *
 * When the inventory position (on-hand + on-order) drops to or below `s`, we
 * suggest an order that lifts it back to `S`. The recommendation never acts on
 * its own — it surfaces a routine requisition for a human, the same "recommend,
 * don't override" pattern the quote ranker and dispatch router use.
 */

import { zForServiceLevel } from "../util/stats.ts";
import type { DemandProfile, ReplenishmentParams, StockPosition } from "./types.ts";

export interface ReorderSuggestion {
  partNumber: string;
  baseId: string;
  /** Mean demand expected during the replenishment lead time. */
  leadTimeDemand: number;
  /** Buffer above lead-time demand for the target service level. */
  safetyStock: number;
  /** Trigger level: order when position falls to/below this (units). */
  reorderPoint: number;
  /** Replenish-up-to level (units). */
  orderUpTo: number;
  /** on-hand + on-order at evaluation time. */
  position: number;
  /** Units to order now to reach `orderUpTo` (0 if not yet triggered). */
  suggestedOrderQty: number;
  /** True when position ≤ reorderPoint — a routine requisition is warranted. */
  reorder: boolean;
}

/** Economic order quantity, or undefined when costs aren't supplied. */
function economicOrderQty(annualDemand: number, params: ReplenishmentParams): number | undefined {
  if (!params.orderCost || !params.holdingCostPerYear || annualDemand <= 0) return undefined;
  return Math.sqrt((2 * annualDemand * params.orderCost) / params.holdingCostPerYear);
}

/**
 * Compute the reorder picture for one part at one base. Pure arithmetic over the
 * demand profile and replenishment params — no clock, no IO.
 */
export function planReorder(
  position: StockPosition,
  demand: DemandProfile,
  params: ReplenishmentParams,
): ReorderSuggestion {
  const leadTimeDemand = demand.meanPerDay * params.leadTimeDays;
  const z = zForServiceLevel(params.serviceLevel);
  // σ over the lead time scales with √leadTime (variance adds across independent days).
  const safetyStock = z * demand.stdDevPerDay * Math.sqrt(params.leadTimeDays);
  const reorderPoint = Math.ceil(leadTimeDemand + safetyStock);

  // Batch size: EOQ when costs are known, else one lead time of demand (a sane floor).
  const eoq = economicOrderQty(demand.meanPerDay * 365, params);
  const batch = Math.ceil(eoq ?? Math.max(leadTimeDemand, 1));
  const orderUpTo = reorderPoint + batch;

  const pos = position.onHand + (position.onOrder ?? 0);
  const reorder = pos <= reorderPoint;
  const suggestedOrderQty = reorder ? Math.max(0, orderUpTo - pos) : 0;

  return {
    partNumber: position.partNumber,
    baseId: position.baseId,
    leadTimeDemand: Math.round(leadTimeDemand * 100) / 100,
    safetyStock: Math.ceil(safetyStock),
    reorderPoint,
    orderUpTo,
    position: pos,
    suggestedOrderQty,
    reorder,
  };
}

/**
 * Plan reorders across a fleet of (part, base) positions. Joins each position to
 * its demand profile and replenishment params by (partNumber, baseId) /
 * partNumber; positions with no demand or no params are skipped (we can't plan
 * what we can't characterise). Returns triggered suggestions first, then the
 * rest, each group ordered by how deep below the reorder point it sits.
 */
export function planReorders(
  positions: readonly StockPosition[],
  demand: readonly DemandProfile[],
  params: readonly ReplenishmentParams[],
): ReorderSuggestion[] {
  const demandKey = (partNumber: string, baseId: string) => `${partNumber}@${baseId}`;
  const demandByKey = new Map(demand.map((d) => [demandKey(d.partNumber, d.baseId), d]));
  const paramsByPart = new Map(params.map((p) => [p.partNumber, p]));

  const suggestions: ReorderSuggestion[] = [];
  for (const position of positions) {
    const d = demandByKey.get(demandKey(position.partNumber, position.baseId));
    const p = paramsByPart.get(position.partNumber);
    if (!d || !p) continue;
    suggestions.push(planReorder(position, d, p));
  }

  // Most urgent first: triggered before not, then by deepest shortfall vs reorder point.
  return suggestions.sort((a, b) => {
    if (a.reorder !== b.reorder) return a.reorder ? -1 : 1;
    return a.position - a.reorderPoint - (b.position - b.reorderPoint);
  });
}
