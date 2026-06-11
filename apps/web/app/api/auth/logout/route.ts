/**
 * POST /api/auth/logout — revoke the current session (DB row deleted, cookie
 * cleared) and land on /login. POST-only: logout mutates state, and sameSite
 * "lax" on the session cookie means a cross-site form can't ride it.
 */

import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";

export async function POST(request: Request) {
  await destroySession();
  return NextResponse.redirect(new URL("/login", request.url), 303);
}
