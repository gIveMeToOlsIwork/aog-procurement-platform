/**
 * Programmatic ERP sync trigger — the same runErpSync()/getErpStatus() the
 * /erp dashboard uses, exposed over HTTP so the pilot harness
 * (scripts/erp-pilot) and, later, schedulers can drive and observe a sync
 * without a browser.
 *
 * Auth note: this route is DELIBERATELY exempt from the session-cookie wall
 * (middleware excludes all of /api, and this handler does not call
 * requireUser) — the pilot harness is a headless fetch() with no cookie jar.
 * Local/ops tooling only: do not expose this deployment to the open internet
 * without putting machine credentials (an API token) in front of it.
 */

import { NextResponse } from "next/server";
import { ERP_DOC_KINDS, getErpStatus, runErpSync } from "@/lib/erp";
import { erpTokenGate } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Current mirror posture (also the pilot's readiness probe). */
export async function GET(request: Request) {
  const denied = erpTokenGate(request);
  if (denied) return denied;
  const status = await getErpStatus();
  return NextResponse.json({
    configured: status.configured,
    total: status.total,
    counts: status.counts,
    failures: status.failures,
    lastSyncedAt: status.lastSyncedAt,
  });
}

/** Run one outbound sync pass and summarise the results per status. */
export async function POST(request: Request) {
  const denied = erpTokenGate(request);
  if (denied) return denied;
  const { configured, results } = await runErpSync();
  if (!configured || !results) {
    return NextResponse.json(
      { configured: false, error: "ERP mirror is gated — set the ERPNEXT_* env vars" },
      { status: 409 },
    );
  }

  const byStatus = { created: 0, updated: 0, skipped: 0, failed: 0 };
  for (const r of results) byStatus[r.status] += 1;
  return NextResponse.json({
    configured: true,
    total: results.length,
    ...byStatus,
    failures: results
      .filter((r) => r.status === "failed")
      .map((r) => ({ kind: r.kind, localId: r.localId, error: r.error })),
    kinds: ERP_DOC_KINDS,
  });
}
