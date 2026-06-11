/**
 * Login-redirect middleware — UX ONLY, NOT SECURITY (see apps/web/lib/auth.ts).
 *
 * This runs on the edge runtime where Prisma cannot reach the database, so it
 * can only check that the `aog_session` cookie EXISTS — not that it names a
 * live session. Its sole job is a polite redirect: anonymous visitors land on
 * /login (carrying `next=<original path>` so login returns them) instead of a
 * half-rendered dashboard. A forged cookie passes this check and is then
 * rejected by `requireUser()` / `requireRole()` in pages and server actions,
 * which is where real enforcement lives.
 *
 * Exclusions (the matcher below):
 *  - /login            — the door itself must be reachable while logged out.
 *  - /api/*            — ALL of /api stays cookie-free. Deliberate: the
 *    /api/erp/sync route is driven by the automated pilot harness
 *    (scripts/erp-pilot/run.mjs), which is a headless fetch() with no cookie
 *    jar; and /api/auth/* must work pre-login by definition. API routes that
 *    need auth enforce it themselves via requireUser().
 *  - _next/*, favicon, and anything with a file extension — static assets.
 */

import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "aog_session"; // mirrors lib/auth.ts (edge can't import Prisma-adjacent modules)

export function middleware(request: NextRequest) {
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();

  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  // Only carry a meaningful destination — "/" is the post-login default anyway.
  if (request.nextUrl.pathname !== "/") {
    login.searchParams.set("next", request.nextUrl.pathname);
  }
  return NextResponse.redirect(login);
}

export const config = {
  // Negative lookahead: run on everything EXCEPT login (exactly /login or
  // /login/*, not /login-anything), api, Next internals, and static files
  // (any path containing a dot, e.g. favicon.ico).
  matcher: ["/((?!login(?:$|/)|api/|_next/|.*\\.).*)"],
};
