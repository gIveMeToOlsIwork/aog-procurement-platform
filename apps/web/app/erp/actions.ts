"use server";

import { revalidatePath } from "next/cache";
import { runErpSync } from "@/lib/erp";

/**
 * Run one outbound sync pass to the adopted ERP (Phase 4, final bullet).
 * Idempotent — `runErpSync` plans by content hash, so re-submitting pushes
 * nothing that already mirrors. When unconfigured it is a no-op (the page
 * renders the gate banner and disables the button anyway).
 */
export async function syncToErp() {
  await runErpSync();
  revalidatePath("/erp");
}
