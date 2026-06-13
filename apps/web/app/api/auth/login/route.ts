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
 * Known gap, accepted for the demo tier: no CSRF token, so a cross-site
 * top-level form POST could log a victim into an attacker-chosen account
 * ("login CSRF"). sameSite=lax protects the session once it exists; add a
 * token here before any production exposure.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createSession, hashPassword, sanitizeNextPath, verifyPassword } from "@/lib/auth";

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

export async function POST(request: Request) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const next = sanitizeNextPath(form.get("next"));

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
