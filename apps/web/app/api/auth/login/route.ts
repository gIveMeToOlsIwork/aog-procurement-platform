/**
 * POST /api/auth/login — exchange email + password (form-encoded) for a
 * session cookie. A route handler rather than a server action on purpose:
 * it is curl-able (the verification transcript in the auth work depends on
 * that), framework-light, and the login page stays a plain HTML form.
 *
 * Failure mode is deliberately uniform: unknown email and wrong password both
 * land on /login?error=1 — the response never distinguishes "no such account"
 * from "bad password" (account-enumeration hygiene), and a dummy scrypt
 * compare keeps the timing of the two paths comparable.
 *
 * Login CSRF is defended by a double-submit token: middleware mints an httpOnly
 * `aog_csrf` cookie, the login form echoes it in a hidden field, and the check
 * below requires the two to match (constant-time). A cross-site form can't read
 * the victim's cookie, so it can't forge the field. A best-effort per-IP rate
 * limit (below) blunts brute force / credential stuffing before scrypt runs.
 */

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { CSRF_COOKIE, createSession, hashPassword, sanitizeNextPath, verifyPassword } from "@/lib/auth";

/** Compared against when the email is unknown, so both paths pay for scrypt. */
const DUMMY_HASH = hashPassword("not-a-real-password");

/**
 * 303 with a RELATIVE Location (RFC 9110 allows it; every browser resolves it
 * against the current origin). NextResponse.redirect() would need an absolute
 * URL built from request.url — but behind a proxy/tunnel request.url reflects
 * the dev server's own address (localhost:3000), not the host the browser is
 * on, sending phones/external visitors to a dead localhost URL.
 */
function seeOther(location: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: location } });
}

// --- Brute-force throttle -----------------------------------------------------
// In-memory sliding window per client IP (first X-Forwarded-For hop), checked
// before scrypt so it also caps CPU burn. FAIL OPEN when no IP can be derived
// (e.g. local dev has no XFF) so we never bucket every visitor into one limiter.
// Behind a proxy that collapses all clients to a single IP this would throttle
// them as a group — tune RL_MAX / RL_WINDOW_MS or the trusted header for your
// deployment. Per server process, same idiom as the ERP in-flight guards.
const attempts = new Map<string, number[]>();
const RL_WINDOW_MS = 300_000;
const RL_MAX = 15;

function rateLimited(request: Request): boolean {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!ip) return false; // can't identify the client → fail open
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < RL_WINDOW_MS);
  if (recent.length >= RL_MAX) {
    attempts.set(ip, recent);
    return true;
  }
  recent.push(now);
  attempts.set(ip, recent);
  return false;
}

export async function POST(request: Request) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const next = sanitizeNextPath(form.get("next"));

  // Throttle before any expensive work (scrypt / DB).
  if (rateLimited(request)) {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: "/login?error=1", "Retry-After": "300" },
    });
  }

  // CSRF double-submit: the hidden field must equal the httpOnly cookie minted
  // by middleware. A cross-site form can't read that cookie, so it can't forge
  // a matching field — which is what defeats login CSRF.
  const cookieToken = (await cookies()).get(CSRF_COOKIE)?.value ?? "";
  const formToken = String(form.get("csrf") ?? "");
  const ct = Buffer.from(cookieToken);
  const ft = Buffer.from(formToken);
  if (ct.length === 0 || ct.length !== ft.length || !timingSafeEqual(ct, ft)) {
    return seeOther("/login?error=1");
  }

  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  const ok = user?.passwordHash
    ? verifyPassword(password, user.passwordHash)
    : (verifyPassword(password, DUMMY_HASH), false);

  if (!ok || !user) {
    const back = new URLSearchParams({ error: "1" });
    if (next !== "/") back.set("next", next); // keep the destination across a retry
    return seeOther(`/login?${back}`);
  }

  await createSession(user.id);
  return seeOther(next);
}
