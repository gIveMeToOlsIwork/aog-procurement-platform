/**
 * A reference HEMS network — illustrative sample data, not production records.
 *
 * One source of truth for the Phase-4 worked example so the runnable demo
 * (`demo/phase4.ts`) and the web dashboards (`apps/web/app/planning`,
 * `.../analytics`) narrate the *same* scenario from the *same* numbers. Real
 * deployments project these record shapes out of Prisma (stock, demand history,
 * delivered legs); here they're hand-built so the logic is legible without a DB.
 */

import type { GeoPoint } from "../domain/types.ts";
import type { DemandProfile, ReplenishmentParams, StockPosition } from "../inventory/types.ts";
import type { DeliveryRecord, SpendRecord } from "../analytics/types.ts";

export interface SampleBase {
  name: string;
  rural: boolean;
  at: GeoPoint;
}

/** A small Pacific-Northwest operator: one hub, two rural spokes. */
export const SAMPLE_BASES: Record<string, SampleBase> = {
  "PNW-1": { name: "Spokane hub", rural: false, at: { lat: 47.62, lng: -117.54 } },
  "PNW-2": { name: "Colville", rural: true, at: { lat: 48.55, lng: -117.9 } },
  "PNW-3": { name: "Sandpoint", rural: true, at: { lat: 48.28, lng: -116.55 } },
};

/** Parts that matter: a grounding rotor link and a routine consumable. */
export const SAMPLE_PARTS: Record<string, string> = {
  "206-040": "Tail-rotor pitch link",
  "FLT-118": "Hydraulic filter element",
};

const positions: StockPosition[] = [
  { partNumber: "206-040", baseId: "PNW-1", onHand: 30 }, // hub holds a central buffer for the spokes
  { partNumber: "206-040", baseId: "PNW-2", onHand: 5 }, //  rural: short → at risk
  { partNumber: "206-040", baseId: "PNW-3", onHand: 11 },
  { partNumber: "FLT-118", baseId: "PNW-1", onHand: 60 },
  { partNumber: "FLT-118", baseId: "PNW-2", onHand: 8 },
];

const demand: DemandProfile[] = [
  { partNumber: "206-040", baseId: "PNW-1", meanPerDay: 1.2, stdDevPerDay: 0.8 },
  { partNumber: "206-040", baseId: "PNW-2", meanPerDay: 1.4, stdDevPerDay: 0.9 },
  { partNumber: "206-040", baseId: "PNW-3", meanPerDay: 0.9, stdDevPerDay: 0.6 },
  { partNumber: "FLT-118", baseId: "PNW-1", meanPerDay: 3.0, stdDevPerDay: 1.0 },
  { partNumber: "FLT-118", baseId: "PNW-2", meanPerDay: 1.0, stdDevPerDay: 0.5 },
];

const params: ReplenishmentParams[] = [
  { partNumber: "206-040", leadTimeDays: 6, serviceLevel: 0.98 },
  { partNumber: "FLT-118", leadTimeDays: 3, serviceLevel: 0.9, orderCost: 25, holdingCostPerYear: 30 },
];

const spend: SpendRecord[] = [
  { supplierName: "Bell OEM", baseId: "PNW-2", category: "rotor", priority: "AOG", amount: 18400 },
  { supplierName: "Bell OEM", baseId: "PNW-1", category: "rotor", priority: "ROUTINE", amount: 9200 },
  { supplierName: "Aero Distributors", baseId: "PNW-3", category: "hydraulics", priority: "CRITICAL", amount: 6100 },
  { supplierName: "Aero Distributors", baseId: "PNW-1", category: "consumables", priority: "ROUTINE", amount: 4300 },
  { supplierName: "PartsBase broker", baseId: "PNW-2", category: "rotor", priority: "AOG", amount: 12750 },
  { supplierName: "Aero Distributors", baseId: "PNW-2", category: "consumables", priority: "ROUTINE", amount: 2600 },
];

// Completed legs over one quarter. Fixed timestamps keep the example deterministic.
const Q_START = new Date("2026-03-01T00:00:00Z");
const at = (hoursAfter: number) => new Date(Q_START.getTime() + hoursAfter * 3_600_000);
const deliveries: DeliveryRecord[] = [
  { provider: "drone", baseId: "PNW-2", priority: "AOG", cost: 64, declaredAt: Q_START, promisedBy: at(4), deliveredAt: at(3) },
  { provider: "drone", baseId: "PNW-3", priority: "CRITICAL", cost: 58, declaredAt: Q_START, promisedBy: at(5), deliveredAt: at(4) },
  { provider: "drone", baseId: "PNW-2", priority: "AOG", cost: 71, declaredAt: Q_START, promisedBy: at(3), deliveredAt: at(5) },
  { provider: "autonomous_ev", baseId: "PNW-3", priority: "ROUTINE", cost: 78, declaredAt: Q_START, promisedBy: at(8), deliveredAt: at(7) },
  { provider: "autonomous_ev", baseId: "PNW-2", priority: "CRITICAL", cost: 70, declaredAt: Q_START, promisedBy: at(6), deliveredAt: at(6) },
  { provider: "hot_shot", baseId: "PNW-2", priority: "AOG", cost: 240, declaredAt: Q_START, promisedBy: at(3), deliveredAt: at(2) },
  { provider: "dedicated_flight", baseId: "PNW-3", priority: "AOG", cost: 1850, declaredAt: Q_START, promisedBy: at(2), deliveredAt: at(2) },
  { provider: "manual_courier", baseId: "PNW-1", priority: "ROUTINE", cost: 120, declaredAt: Q_START, promisedBy: at(10), deliveredAt: at(9) },
];

/** Everything the Phase-4 functions need to tell one coherent story. */
export const SAMPLE_NETWORK = {
  bases: SAMPLE_BASES,
  parts: SAMPLE_PARTS,
  baseLocations: new Map(Object.entries(SAMPLE_BASES).map(([id, b]) => [id, b.at])),
  positions,
  demand,
  params,
  spend,
  deliveries,
} as const;
