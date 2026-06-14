/**
 * Programmatic ERP mirror repair — the same repairErpMirror() the
 * /erp/reconcile page uses, exposed over HTTP so the pilot harness
 * (scripts/erp-pilot) can exercise the full detect→repair→re-push loop without
 * a browser. Repair never imports ERP-side edits: it re-asserts the platform's
 * truth OUTBOUND (drifted docs re-push over the edit; missing docs re-create).
 *
 * Auth note: this route is DELIBERATELY exempt from the session-cookie wall
 * (middleware excludes all of /api, and this handler does not call
 * requireUser) — the pilot harness is a headless fetch() with no cookie jar.
 * Local/ops tooling only: do not expose this deployment to the open internet
 * without putting machine credentials (an API token) in front of it.
 */

import { NextResponse } from "next/server";
import { repairErpMirror } from "@/lib/erp";
import { erpTokenGate } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Invalidate drifted/missing mirror records, then run one outbound sync pass. */
export async function POST(request: Request) {
  const denied = erpTokenGate(request);
  if (denied) return denied;
  const { configured, repaired, results } = await repairErpMirror();
  if (!configured) {
    return NextResponse.json(
      { configured: false, error: "ERP mirror is gated — set the ERPNEXT_* env vars" },
      { status: 409 },
    );
  }

  const byStatus = { created: 0, updated: 0, skipped: 0, failed: 0 };
  for (const r of results ?? []) byStatus[r.status] += 1;
  return NextResponse.json({
    configured: true,
    repaired, // drifted + missing records invalidated for re-push
    total: results?.length ?? 0,
    ...byStatus,
    failures: (results ?? [])
      .filter((r) => r.status === "failed")
      .map((r) => ({ kind: r.kind, localId: r.localId, error: r.error })),
  });
}
