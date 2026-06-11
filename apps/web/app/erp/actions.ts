"use server";

import { revalidatePath } from "next/cache";
import { runErpSync } from "@/lib/erp";
import { requireUser } from "@/lib/auth";

/**
 * Run one outbound sync pass to the adopted ERP (Phase 4, final bullet).
 * Idempotent — `runErpSync` plans by content hash, so re-submitting pushes
 * nothing that already mirrors. When unconfigured it is a no-op (the page
 * renders the gate banner and disables the button anyway).
 *
 * Auth note: THIS action requires a logged-in user (it's triggered from the
 * dashboard); the cookie-free programmatic trigger for the pilot harness is
 * the /api/erp/sync route, deliberately exempt — see apps/web/middleware.ts.
 */
export async function syncToErp() {
  await requireUser();
  await runErpSync();
  revalidatePath("/erp");
}
