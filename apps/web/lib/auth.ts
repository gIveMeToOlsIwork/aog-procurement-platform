/**
 * Authentication core (production hardening — real auth).
 *
 * Session-cookie auth with ZERO new dependencies: passwords are scrypt-hashed
 * via node:crypto, sessions are plain DB rows (`Session` in prisma/schema.prisma),
 * and the browser carries only an opaque session id in the httpOnly
 * `aog_session` cookie. All authority lives server-side — stealing the cookie
 * value grants exactly one revocable session, never the password.
 *
 * WHERE ENFORCEMENT LIVES (read this before "fixing" the middleware):
 * `apps/web/middleware.ts` runs on the edge runtime, where Prisma cannot open
 * the database — so the middleware checks only cookie PRESENCE, purely as
 * redirect-to-login UX. A forged `aog_session=anything` cookie sails past it
 * by design. Real enforcement is `requireUser()` / `requireRole()` below,
 * called at the top of every authenticated page AND every mutating server
 * action (apps/web/app/actions.ts, apps/web/app/erp/actions.ts), which
 * validate the session against the DB.
 *
 * Password storage format: `scrypt:<saltHex>:<hashHex>` — self-describing so a
 * future algorithm migration (argon2 etc.) can detect old hashes by prefix and
 * re-hash on next successful login. Comparison uses timingSafeEqual so a
 * wrong password costs the same time as a nearly-right one.
 */

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/** Cookie carrying the opaque session id. */
export const SESSION_COOKIE = "aog_session";

/**
 * Cookie carrying the CSRF double-submit token. Minted by middleware (edge-safe
 * random), embedded as a hidden field on the login/logout forms, and compared
 * to that field by the auth route handlers. httpOnly: only the server reads it.
 */
export const CSRF_COOKIE = "aog_csrf";

/** Sessions live 7 days; rolling renewal is a future nicety, not a need. */
const SESSION_TTL_MS = 7 * 24 * 3_600_000;

/** scrypt output length (bytes). 64 matches Node's own docs examples. */
const KEY_LENGTH = 64;

// --- Passwords ---------------------------------------------------------------

/** Hash a plaintext password into the stored `scrypt:<saltHex>:<hashHex>` form. */
export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, KEY_LENGTH);
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

/**
 * Verify a plaintext password against a stored hash. Returns false (never
 * throws) on malformed/legacy values, so a bad row degrades to "cannot log in"
 * rather than a 500 on the login route.
 */
export function verifyPassword(plain: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  // Hard length check, not just non-empty: invalid hex decodes to an EMPTY
  // buffer, and scrypt with keylen 0 also returns an empty buffer — two empty
  // buffers compare equal, which would turn a corrupt row into a skeleton key.
  if (expected.length !== KEY_LENGTH) return false;
  const actual = scryptSync(plain, Buffer.from(saltHex, "hex"), KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}

/**
 * Only same-origin, path-only redirect targets survive (login's `next` param).
 * Resolving the candidate against a fixed origin and demanding it stays there
 * kills the whole open-redirect family in one move: absolute URLs
 * (https://evil.example), protocol-relative ("//evil.example"), and backslash
 * tricks ("/\evil.example", which new URL() treats as "//evil.example").
 */
export function sanitizeNextPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  try {
    const probe = new URL(value, "http://probe.internal");
    if (probe.origin !== "http://probe.internal") return "/";
    return probe.pathname + probe.search;
  } catch {
    return "/";
  }
}

// --- Session lifecycle ---------------------------------------------------------

/**
 * Create a DB session for the user and set the `aog_session` cookie.
 * httpOnly (no script access), sameSite lax (survives top-level navigation,
 * blocks cross-site POSTs), secure in production only (local dev is http).
 */
export async function createSession(userId: string): Promise<void> {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const session = await prisma.session.create({ data: { userId, expiresAt } });

  const store = await cookies();
  store.set(SESSION_COOKIE, session.id, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    expires: expiresAt,
  });
}

/**
 * Destroy the current session: delete the DB row (revokes the credential even
 * if a copy of the cookie survives elsewhere) and clear the cookie.
 */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  const sessionId = store.get(SESSION_COOKIE)?.value;
  if (sessionId) {
    // deleteMany, not delete: logging out with an already-deleted (or forged)
    // session id must not throw — the end state is identical.
    await prisma.session.deleteMany({ where: { id: sessionId } });
  }
  store.delete(SESSION_COOKIE);
}

// --- Current user ----------------------------------------------------------------

/**
 * Resolve the logged-in user from the session cookie, or null when absent,
 * unknown, or expired. Expired rows are deleted on sight — every login page
 * render doubles as a tiny garbage-collection pass, so no sweeper job exists.
 *
 * Wrapped in React `cache()`: the layout header, pages and actions can all ask
 * "who is this?" within one request and Prisma is hit exactly once.
 */
export const getCurrentUser = cache(async () => {
  const store = await cookies();
  const sessionId = store.get(SESSION_COOKIE)?.value;
  if (!sessionId) return null;

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    // select, not include: passwordHash must never ride along on the object
    // every page handles — a future `<Client user={user}>` must not be able
    // to serialize it to the browser by accident.
    include: { user: { select: { id: true, email: true, name: true, role: true } } },
  });
  if (!session) return null;

  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }

  return session.user;
});

/** The logged-in user, or a redirect to /login — for pages and server actions. */
export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/**
 * The logged-in user, who must additionally hold one of the given roles.
 * Throws (rather than redirects): the caller IS authenticated, they just lack
 * authority — server actions surface the message as the action error.
 */
export async function requireRole(...roles: string[]) {
  const user = await requireUser();
  if (!roles.includes(user.role)) {
    throw new Error(
      `This action requires role ${roles.join(" or ")} — you are ${user.role}.`,
    );
  }
  return user;
}

// --- ERP route bearer-token gate ---------------------------------------------

/**
 * Optional bearer-token wall for the deliberately cookie-free /api/erp/* routes
 * — they WRITE into the financial mirror, yet are exempt from the session wall
 * so the headless pilot harness can drive them. Unset ERP_PILOT_TOKEN keeps
 * them byte-for-byte open (the pilot sends no auth header, so it stays green);
 * when the env var IS set, every ERP route requires `Authorization: Bearer
 * <token>`. Returns a 401 response to short-circuit the handler, or null to
 * proceed. Constant-time compare so the token can't be guessed by timing.
 */
export function erpTokenGate(request: Request): NextResponse | null {
  const want = process.env.ERP_PILOT_TOKEN;
  if (!want) return null; // gate disabled — open, exactly as the pilot expects
  const got = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${want}`;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  return ok ? null : NextResponse.json({ error: "unauthorized" }, { status: 401 });
}
