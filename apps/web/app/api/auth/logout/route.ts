/**
 * POST /api/auth/logout — revoke the current session (DB row deleted, cookie
 * cleared) and land on /login. POST-only: logout mutates state, and sameSite
 * "lax" on the session cookie means a cross-site form can't ride it.
 */

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { timingSafeEqual } from "node:crypto";
import { CSRF_COOKIE, destroySession } from "@/lib/auth";

export async function POST(request: Request) {
  // CSRF double-submit (same contract as login): a forged cross-site POST can't
  // supply a field matching the httpOnly cookie, so it can't force a logout.
  const form = await request.formData();
  const cookieToken = (await cookies()).get(CSRF_COOKIE)?.value ?? "";
  const formToken = String(form.get("csrf") ?? "");
  const ct = Buffer.from(cookieToken);
  const ft = Buffer.from(formToken);
  if (ct.length === 0 || ct.length !== ft.length || !timingSafeEqual(ct, ft)) {
    // Bad/absent token — ignore the request (don't destroy the session).
    return new NextResponse(null, { status: 303, headers: { Location: "/" } });
  }

  await destroySession();
  // Relative Location, not NextResponse.redirect(new URL(..., request.url)):
  // behind a proxy/tunnel request.url is the dev server's own localhost
  // address, which external browsers can't reach.
  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
