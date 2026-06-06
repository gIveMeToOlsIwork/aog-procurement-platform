/**
 * SLA & fleet performance analytics (Phase 4).
 *
 * Two questions an ops dashboard must answer once logistics is company-wide:
 *   1. Are we hitting our SLAs? — on-time rate and AOG-resolution time.
 *   2. Which provider delivers cheapest per leg? — cost-per-delivery by provider,
 *      the number that tells you when the autonomous economics have actually
 *      crossed over (the whole Phase-3/4 bet).
 *
 * Delivered legs only feed timing stats; in-flight legs (no `deliveredAt`) are
 * counted but excluded from on-time/lateness, so a dashboard never reports a
 * not-yet-late shipment as on-time. Pure rollups over DeliveryRecord.
 */

import type { ProviderKind } from "../domain/types.ts";
import type { DeliveryRecord } from "./types.ts";

const HOUR_MS = 3_600_000;

export interface SlaSummary {
  /** Legs in the data set (delivered + in-flight). */
  total: number;
  /** Legs with a `deliveredAt` — the denominator for timing stats. */
  delivered: number;
  /** Delivered on or before `promisedBy`, as a share of delivered. 0..1. */
  onTimeRate: number;
  /** Delivered after `promisedBy`. */
  breaches: number;
  /** Mean declared → delivered time, in hours (AOG resolution speed). */
  avgResolutionHours: number;
}

/** Per-provider cost and reliability — the autonomy crossover scoreboard. */
export interface ProviderPerformance {
  provider: ProviderKind;
  deliveries: number;
  totalCost: number;
  avgCostPerDelivery: number;
  onTimeRate: number;
}

const round = (n: number) => Math.round(n * 100) / 100;
const isOnTime = (d: DeliveryRecord) => !!d.deliveredAt && d.deliveredAt.getTime() <= d.promisedBy.getTime();

/** On-time rate and average AOG-resolution time across a set of legs. */
export function summariseSla(records: readonly DeliveryRecord[]): SlaSummary {
  const delivered = records.filter((r) => r.deliveredAt);
  const onTime = delivered.filter(isOnTime).length;
  const resolutionHours = delivered.reduce(
    (sum, r) => sum + (r.deliveredAt!.getTime() - r.declaredAt.getTime()) / HOUR_MS,
    0,
  );

  return {
    total: records.length,
    delivered: delivered.length,
    onTimeRate: delivered.length === 0 ? 0 : round(onTime / delivered.length),
    breaches: delivered.length - onTime,
    avgResolutionHours: delivered.length === 0 ? 0 : round(resolutionHours / delivered.length),
  };
}

/**
 * Cost-per-delivery and on-time rate grouped by provider, cheapest-per-leg
 * first. This is the table that shows when `autonomous_ev` / `drone` undercut
 * the human-driven modes — the signal to shift volume onto autonomy.
 */
export function costPerProvider(records: readonly DeliveryRecord[]): ProviderPerformance[] {
  const groups = new Map<ProviderKind, DeliveryRecord[]>();
  for (const r of records) {
    const g = groups.get(r.provider) ?? [];
    g.push(r);
    groups.set(r.provider, g);
  }

  const out: ProviderPerformance[] = [];
  for (const [provider, legs] of groups) {
    const totalCost = legs.reduce((s, r) => s + r.cost, 0);
    const delivered = legs.filter((r) => r.deliveredAt);
    const onTime = delivered.filter(isOnTime).length;
    out.push({
      provider,
      deliveries: legs.length,
      totalCost: round(totalCost),
      avgCostPerDelivery: legs.length === 0 ? 0 : round(totalCost / legs.length),
      onTimeRate: delivered.length === 0 ? 0 : round(onTime / delivered.length),
    });
  }

  return out.sort((a, b) => a.avgCostPerDelivery - b.avgCostPerDelivery);
}
