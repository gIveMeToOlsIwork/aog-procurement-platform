/**
 * Inter-base transfers — rebalance before you buy (Phase 4).
 *
 * When one base is below its reorder point for a part while another base is
 * sitting above its replenish-up-to level on the *same* part, the cheapest fix
 * is a transfer, not a purchase: the part already exists, it's already
 * airworthy, and moving it is a dispatch leg the logistics layer (Phases 1–3)
 * already knows how to run. This is exactly the Phase-4 thesis — as autonomous
 * transport gets cheap, idle stock flows to where it's needed instead of capital
 * being tied up in duplicate buys.
 *
 * This module *recommends* the moves (what, from where, to where, how far). It
 * does not dispatch — handing a recommendation to the FulfillmentProvider router
 * is the caller's job, keeping planning and execution cleanly separated.
 */

import type { GeoPoint } from "../domain/types.ts";
import { haversineKm } from "../util/geo.ts";
import type { ReorderSuggestion } from "./reorder.ts";

export interface TransferRecommendation {
  partNumber: string;
  fromBaseId: string;
  toBaseId: string;
  /** Units to move. */
  quantity: number;
  /** Great-circle distance between the two bases (km) — informs the dispatch leg. */
  distanceKm: number;
}

/**
 * Units a base can give up without dropping below its own replenish-up-to level.
 * Only stock strictly above `orderUpTo` (S) is freely movable — we never rob a
 * base down into its safety buffer to feed another.
 */
function movableSurplus(s: ReorderSuggestion): number {
  return Math.max(0, s.position - s.orderUpTo);
}

/**
 * Propose inter-base transfers from surplus bases to deficit bases, per part,
 * pulling from the nearest surplus first. Deficit need is each triggered
 * suggestion's `suggestedOrderQty`; transfers reduce that residual buy. Surplus
 * bases lacking a known location are skipped (we can't route or rank them).
 *
 * Returns one recommendation per (source, destination, part) move, most urgent
 * deficits served first.
 */
export function recommendTransfers(
  suggestions: readonly ReorderSuggestion[],
  baseLocations: ReadonlyMap<string, GeoPoint>,
): TransferRecommendation[] {
  const parts = new Set(suggestions.map((s) => s.partNumber));
  const recommendations: TransferRecommendation[] = [];

  for (const partNumber of parts) {
    const forPart = suggestions.filter((s) => s.partNumber === partNumber);

    // Deficits keep their original (most-urgent-first) order from planReorders.
    const deficits = forPart
      .filter((s) => s.reorder && s.suggestedOrderQty > 0)
      .map((s) => ({ baseId: s.baseId, need: s.suggestedOrderQty }));

    // Mutable surplus pool: bases with movable units and a known location.
    const surpluses = forPart
      .map((s) => ({ baseId: s.baseId, available: movableSurplus(s) }))
      .filter((s) => s.available > 0 && baseLocations.has(s.baseId));

    for (const deficit of deficits) {
      const to = baseLocations.get(deficit.baseId);
      if (!to) continue; // can't route to an unlocated base

      // Nearest surplus first.
      const ranked = surpluses
        .filter((s) => s.available > 0 && s.baseId !== deficit.baseId)
        .map((s) => ({ s, distanceKm: haversineKm(baseLocations.get(s.baseId)!, to) }))
        .sort((a, b) => a.distanceKm - b.distanceKm);

      for (const { s, distanceKm } of ranked) {
        if (deficit.need <= 0) break;
        const quantity = Math.min(deficit.need, s.available);
        if (quantity <= 0) continue;
        recommendations.push({
          partNumber,
          fromBaseId: s.baseId,
          toBaseId: deficit.baseId,
          quantity,
          distanceKm: Math.round(distanceKm * 10) / 10,
        });
        s.available -= quantity;
        deficit.need -= quantity;
      }
    }
  }

  return recommendations;
}
