/**
 * Programmatic ERP reconciliation — the same runErpReconciliation() the
 * /erp/reconcile page uses, exposed over HTTP so the pilot harness
 * (scripts/erp-pilot) and, later, schedulers can verify the mirror without a
 * browser. Read-only: one ERP read per previously-pushed document, no writes
 * anywhere — reconciliation is DETECTION of ERP-side edits, never import.
 *
 * Auth note: this route is DELIBERATELY exempt from the session-cookie wall
 * (middleware excludes all of /api, and this handler does not call
 * requireUser) — the pilot harness is a headless fetch() with no cookie jar.
 * Local/ops tooling only: do not expose this deployment to the open internet
 * without putting machine credentials (an API token) in front of it.
 */

import { NextResponse } from "next/server";
import { runErpReconciliation } from "@/lib/erp";
import { erpTokenGate } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Read back the mirror and report drift per document. */
export async function GET(request: Request) {
  const denied = erpTokenGate(request);
  if (denied) return denied;
  const report = await runErpReconciliation();
  if (!report.configured) {
    return NextResponse.json(
      { configured: false, error: "ERP mirror is gated — set the ERPNEXT_* env vars" },
      { status: 409 },
    );
  }

  return NextResponse.json({
    configured: true,
    checked: report.checked,
    skipped: report.skipped,
    counts: report.counts,
    // Clean rows confirm the mirror; the interesting payload is everything else.
    findings: report.findings.filter((f) => f.verdict !== "clean"),
  });
}
