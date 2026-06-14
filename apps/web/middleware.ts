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
 * It ALSO mints the CSRF double-submit token (`aog_csrf`) on first contact —
 * the login/logout forms echo it in a hidden field and the auth route handlers
 * require the two to match, defeating login/logout CSRF. crypto.randomUUID is
 * edge-safe; forwarding the minted value on the request lets the same render
 * read it into the form.
 *
 * Exclusions (the matcher below):
 *  - /api/*            — ALL of /api stays cookie-free. Deliberate: the
 *    /api/erp/* routes are driven by the automated pilot harness
 *    (scripts/erp-pilot/run.mjs), a headless fetch() with no cookie jar; and
 *    /api/auth/* must work pre-login by definition. API routes that need auth
 *    enforce it themselves (requireUser / erpTokenGate).
 *  - _next/*, favicon, and anything with a file extension — static assets.
 *  NOTE: /login IS matched now (so the CSRF cookie is minted for its form); the
 *  handler special-cases it to avoid a redirect loop.
 */

import { NextResponse, type NextRequest } from "next/server";

// Mirror lib/auth.ts — the edge runtime can't import Prisma-adjacent modules.
const SESSION_COOKIE = "aog_session";
const CSRF_COOKIE = "aog_csrf";

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Mint a CSRF token if the browser doesn't carry one yet. Setting it on the
  // request (then forwarding via next({ request })) makes the freshly-minted
  // value readable by the same RSC render, so the hidden field always matches.
  let csrf = request.cookies.get(CSRF_COOKIE)?.value;
  const mint = !csrf;
  if (mint) {
    csrf = crypto.randomUUID();
    request.cookies.set(CSRF_COOKIE, csrf);
  }
  const withCsrf = (res: NextResponse): NextResponse => {
    if (mint) {
      res.cookies.set(CSRF_COOKIE, csrf!, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      });
    }
    return res;
  };

  // /login stays reachable while logged out; everywhere else a missing session
  // cookie earns a polite redirect (UX only — real auth is requireUser()).
  if (pathname === "/login" || request.cookies.has(SESSION_COOKIE)) {
    return withCsrf(NextResponse.next({ request: { headers: request.headers } }));
  }

  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  // Only carry a meaningful destination — "/" is the post-login default anyway.
  if (pathname !== "/") login.searchParams.set("next", pathname);
  return withCsrf(NextResponse.redirect(login));
}

export const config = {
  // Run on everything EXCEPT api, Next internals, and static files (any path
  // containing a dot, e.g. favicon.ico). /login is included so its form gets a
  // CSRF cookie; the handler avoids a redirect loop on it.
  matcher: ["/((?!api/|_next/|.*\\.).*)"],
};
