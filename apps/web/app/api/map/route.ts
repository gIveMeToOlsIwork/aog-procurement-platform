/**
 * GET /api/map — the fleet-map payload (bases, aircraft with live OpenSky
 * overlay, moving dispatch legs) as JSON for the dashboard map's poller.
 *
 * Auth note: the middleware deliberately exempts all of /api (it can only
 * check cookie presence on the edge anyway — see apps/web/lib/auth.ts), so
 * this handler enforces the session itself via requireUser(). Unlike the ERP
 * pilot routes, there is no headless consumer here: the only caller is the
 * logged-in dashboard, so a cookie wall is the right shape.
 *
 * Budget note: polling this route is cheap — fleet-map.ts holds its own 120s
 * cache in front of OpenSky, so request volume here never multiplies credit
 * spend. Clients should still poll at >= 30s out of politeness.
 */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getFleetMapPayload } from "@/lib/fleet-map";

export const dynamic = "force-dynamic";

export async function GET() {
  await requireUser();
  return NextResponse.json(await getFleetMapPayload());
}
