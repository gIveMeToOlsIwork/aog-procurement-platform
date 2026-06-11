"use server";

import { revalidatePath } from "next/cache";
import { repairErpMirror } from "@/lib/erp";
import { requireUser } from "@/lib/auth";

/**
 * Repair the ERP mirror: re-assert the platform's truth OUTBOUND. Drifted
 * records get their stored hash blanked (next sync re-pushes over the
 * ERP-side edit); missing records also lose their externalId (next sync
 * re-creates the document). Nothing is ever imported from the ERP. The repair
 * runner is in-flight-guarded, so a double-clicked button coalesces onto the
 * pass already running. Both /erp and /erp/reconcile show mirror posture, so
 * both revalidate.
 *
 * Auth note: THIS action requires a logged-in user (it's triggered from the
 * dashboard); the cookie-free programmatic trigger for the pilot harness is
 * the /api/erp/repair route, deliberately exempt — see apps/web/middleware.ts.
 */
export async function repairMirror() {
  await requireUser();
  await repairErpMirror();
  revalidatePath("/erp");
  revalidatePath("/erp/reconcile");
}
