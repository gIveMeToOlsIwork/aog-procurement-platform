/**
 * Regulatory gating for autonomous providers (Phase 3).
 *
 * Autonomy is not blocked by physics alone — it is blocked by *law*. Road
 * autonomy approvals vary by jurisdiction and drone BVLOS (beyond visual line of
 * sight) is heavily restricted. This is a first-class, per-jurisdiction gate
 * (see docs/ROADMAP.md §3 risks): a route is only flyable/driveable where the
 * relevant authorisation is held.
 *
 * Kept deliberately simple and honest: a jurisdiction is a bounding box with the
 * approvals it grants. A real deployment would resolve a point to a jurisdiction
 * via a geo service and read live authorisations; the seam is the same.
 */

import type { GeoPoint } from "../domain/types.ts";

/** The kinds of regulatory authorisation an autonomous mode can require. */
export type Authorisation = "road_autonomy" | "bvlos";

export interface RegionBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

/** A jurisdiction we operate in and the autonomy approvals it grants. */
export interface ApprovedRegion {
  name: string;
  bounds: RegionBounds;
  /** Ground autonomous-vehicle operation is approved here. */
  roadAutonomy: boolean;
  /** Drone BVLOS operation is authorised here. */
  bvlos: boolean;
}

/**
 * Default operating footprint. The Pacific Northwest corridor where the central
 * hub and the demo bases sit — both road autonomy and BVLOS are live here. Other
 * jurisdictions remain gated until their approvals land, exactly as in reality.
 */
export const DEFAULT_APPROVED_REGIONS: readonly ApprovedRegion[] = [
  {
    name: "US-PNW",
    bounds: { minLat: 45, maxLat: 49, minLng: -125, maxLng: -116 },
    roadAutonomy: true,
    bvlos: true,
  },
];

function within(point: GeoPoint, b: RegionBounds): boolean {
  return point.lat >= b.minLat && point.lat <= b.maxLat && point.lng >= b.minLng && point.lng <= b.maxLng;
}

/** The approved region a point falls in, or undefined if outside all of them. */
export function regionFor(point: GeoPoint, regions: readonly ApprovedRegion[]): ApprovedRegion | undefined {
  return regions.find((r) => within(point, r.bounds));
}

/**
 * True only if *every* point on the route holds the required authorisation. An
 * autonomous vehicle drives/flies the whole corridor, so endpoint approval in
 * both the origin and destination jurisdictions is the minimum bar.
 */
export function isAuthorised(
  authorisation: Authorisation,
  points: readonly GeoPoint[],
  regions: readonly ApprovedRegion[],
): boolean {
  return points.every((p) => {
    const region = regionFor(p, regions);
    if (!region) return false;
    return authorisation === "road_autonomy" ? region.roadAutonomy : region.bvlos;
  });
}
