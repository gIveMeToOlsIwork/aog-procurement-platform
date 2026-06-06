/**
 * Spend analytics — "where does the money go?" (Phase 4).
 *
 * A single pass over settled purchase lines that rolls spend up along the axes a
 * procurement lead actually asks about: by supplier (negotiating leverage), by
 * base (cost centre), by category (what we burn money on), and by priority (how
 * much we pay for the AOG premium vs. routine restock). Pure aggregation — no
 * clock, no IO.
 */

import type { Priority } from "../domain/types.ts";
import type { SpendRecord } from "./types.ts";

export interface SpendSummary {
  totalSpend: number;
  orderCount: number;
  bySupplier: Record<string, number>;
  byBase: Record<string, number>;
  byCategory: Record<string, number>;
  byPriority: Record<Priority, number>;
  /**
   * Share of spend incurred at AOG priority — the premium the platform exists to
   * shrink (predictive stocking moves spend from AOG to ROUTINE). 0..1.
   */
  aogSpendShare: number;
}

function add(into: Record<string, number>, key: string, amount: number): void {
  into[key] = (into[key] ?? 0) + amount;
}

/** Roll up spend across suppliers, bases, categories and priority in one pass. */
export function summariseSpend(records: readonly SpendRecord[]): SpendSummary {
  const bySupplier: Record<string, number> = {};
  const byBase: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  const byPriority: Record<Priority, number> = { AOG: 0, CRITICAL: 0, ROUTINE: 0 };

  let totalSpend = 0;
  for (const r of records) {
    totalSpend += r.amount;
    add(bySupplier, r.supplierName, r.amount);
    add(byBase, r.baseId, r.amount);
    add(byCategory, r.category, r.amount);
    byPriority[r.priority] += r.amount;
  }

  const round = (n: number) => Math.round(n * 100) / 100;
  const roundAll = (rec: Record<string, number>) => {
    for (const k of Object.keys(rec)) rec[k] = round(rec[k]);
    return rec;
  };

  return {
    totalSpend: round(totalSpend),
    orderCount: records.length,
    bySupplier: roundAll(bySupplier),
    byBase: roundAll(byBase),
    byCategory: roundAll(byCategory),
    byPriority: roundAll(byPriority) as Record<Priority, number>,
    aogSpendShare: totalSpend === 0 ? 0 : round(byPriority.AOG / totalSpend),
  };
}
