/**
 * /login — the only public page. A plain HTML form POSTing to the
 * /api/auth/login route handler (no client JS, no server action — see the
 * route's header for why). The `next` search param (set by middleware when an
 * anonymous request is bounced here) rides along as a hidden field so a
 * successful login lands where the user was originally headed.
 *
 * The demo-credentials block is intentional: this is a seeded demo platform,
 * and a login wall that forces a trip to prisma/seed.mjs is just friction.
 */

import { cookies } from "next/headers";
import { sanitizeNextPath, CSRF_COOKIE } from "@/lib/auth";

const DEMO_LOGINS = [
  { email: "proc@hems.example", role: "PROCUREMENT" },
  { email: "approver@hems.example", role: "APPROVER" },
  { email: "liaison@hems.example", role: "MAINTENANCE_LIAISON" },
];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const params = await searchParams;
  // The same sanitizer the login route applies — the hidden field must never
  // be the place a hostile ?next= survives until the POST.
  const next = sanitizeNextPath(params.next);
  // CSRF double-submit token, minted by middleware; echoed in the hidden field.
  const csrf = (await cookies()).get(CSRF_COOKIE)?.value ?? "";

  return (
    <section className="card" style={{ maxWidth: 420, margin: "48px auto" }}>
      <h2 style={{ marginTop: 0 }}>AOG Procurement &amp; Logistics</h2>
      <p className="muted small">Sign in to the operations platform.</p>

      <form method="post" action="/api/auth/login">
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="csrf" value={csrf} />
        <label htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          aria-invalid={params.error ? true : undefined}
          aria-describedby={params.error ? "login-error" : undefined}
        />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={params.error ? true : undefined}
          aria-describedby={params.error ? "login-error" : undefined}
        />
        {params.error ? (
          <p id="login-error" role="alert" className="small" style={{ color: "var(--aog)" }}>
            That email and password combination didn&apos;t work.
          </p>
        ) : null}
        <div className="row" style={{ marginTop: 14 }}>
          <button type="submit">Sign in</button>
        </div>
      </form>

      <div className="muted small" style={{ marginTop: 18 }}>
        <p style={{ marginBottom: 4 }}>
          Demo logins (shared password <code>aog-demo</code>):
        </p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {DEMO_LOGINS.map(({ email, role }) => (
            <li key={email}>
              {email} · {role}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
