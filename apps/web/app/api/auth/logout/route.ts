/**
 * POST /api/auth/logout — revoke the current session (DB row deleted, cookie
 * cleared) and land on /login. POST-only: logout mutates state, and sameSite
 * "lax" on the session cookie means a cross-site form can't ride it.
 */

import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";

export async function POST() {
  await destroySession();
  // Relative Location, not NextResponse.redirect(new URL(..., request.url)):
  // behind a proxy/tunnel request.url is the dev server's own localhost
  // address, which external browsers can't reach.
  return new NextResponse(null, { status: 303, headers: { Location: "/login" } });
}
