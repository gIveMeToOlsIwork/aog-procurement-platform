/**
 * Analytics input records (Phase 4 — spend, SLA, cost-per-delivery).
 *
 * Once the platform runs all-company logistics, the questions stop being "where
 * is this one part?" and become "where does the money go, are we hitting our
 * SLAs, and which provider actually delivers cheapest per leg?". These are the
 * flat fact records the analytics functions roll up — deliberately thin and
 * source-agnostic so they can be projected from PurchaseOrders, AogEvents and
 * DispatchJobs (see docs/ARCHITECTURE.md §4) without dragging Prisma into core.
 */

import type { Priority, ProviderKind } from "../domain/types.ts";

/** One settled purchase line — the unit of spend analysis. */
export interface SpendRecord {
  supplierName: string;
  baseId: string;
  /** Coarse part grouping (e.g. ATA chapter or category) for spend breakdowns. */
  category: string;
  priority: Priority;
  /** Total line amount (currency-minor-agnostic; caller keeps one currency). */
  amount: number;
}

/**
 * One completed dispatch leg — the unit of fleet/SLA analysis. `promisedBy` is
 * the SLA commitment; `deliveredAt` is reality. AOG-resolution timing comes from
 * `declaredAt` (when the part was needed) to `deliveredAt`.
 */
export interface DeliveryRecord {
  provider: ProviderKind;
  baseId: string;
  priority: Priority;
  cost: number;
  /** When the need was declared (e.g. AOG declared / requisition raised). */
  declaredAt: Date;
  /** SLA commitment for arrival. */
  promisedBy: Date;
  /** Actual arrival; undefined if still in flight (excluded from on-time stats). */
  deliveredAt?: Date;
}
