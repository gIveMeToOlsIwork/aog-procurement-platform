/**
 * /login — the only public page. Plain HTML forms POSTing to the
 * /api/auth/login route handler (no client JS, no server action — see the
 * route's header for why). The `next` search param (set by middleware when an
 * anonymous request is bounced here) rides along as a hidden field so a
 * successful login lands where the user was originally headed.
 *
 * This is a seeded DEMO, so the headline affordance is one-click role sign-in:
 * each button posts the shared demo password to the same CSRF-guarded route as
 * the manual form. Role matters — APPROVER unlocks PO approval (separation of
 * duties); PROCUREMENT / MAINTENANCE_LIAISON drive the rest of the flow — so a
 * button per seeded role lets a viewer demo the RBAC without hunting the seed.
 */

import { cookies } from "next/headers";
import { sanitizeNextPath, CSRF_COOKIE } from "@/lib/auth";

/** Shared seed password (prisma/seed.mjs DEMO_PASSWORD) — demo tier only. */
const DEMO_PASSWORD = "aog-demo";

const DEMO_LOGINS = [
  {
    email: "proc@hems.example",
    role: "PROCUREMENT",
    label: "Procurement",
    hint: "declare AOG, source, dispatch, receive, resolve",
  },
  {
    email: "approver@hems.example",
    role: "APPROVER",
    label: "Approver",
    hint: "the only role that can approve a purchase order",
  },
  {
    email: "liaison@hems.example",
    role: "MAINTENANCE_LIAISON",
    label: "Maintenance liaison",
    hint: "ops view; same actions as procurement",
  },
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
  // CSRF double-submit token, minted by middleware; echoed in every form below.
  const csrf = (await cookies()).get(CSRF_COOKIE)?.value ?? "";

  return (
    <section className="card" style={{ maxWidth: 420, margin: "48px auto" }}>
      <h2 style={{ marginTop: 0 }}>AOG Procurement &amp; Logistics</h2>
      <p className="muted small">Sign in to the operations platform.</p>

      {params.error ? (
        <p id="login-error" role="alert" className="small" style={{ color: "var(--aog)" }}>
          That email and password combination didn&apos;t work.
        </p>
      ) : null}

      <p className="muted small" style={{ marginTop: 8, marginBottom: 8 }}>
        Demo — one click to sign in as:
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {DEMO_LOGINS.map(({ email, role, label, hint }) => (
          <form key={email} method="post" action="/api/auth/login">
            <input type="hidden" name="next" value={next} />
            <input type="hidden" name="csrf" value={csrf} />
            <input type="hidden" name="email" value={email} />
            <input type="hidden" name="password" value={DEMO_PASSWORD} />
            <button type="submit" className="secondary" style={{ width: "100%", textAlign: "left" }}>
              Sign in as {label}{" "}
              <span className="muted" style={{ fontWeight: 400 }}>
                · {role}
              </span>
              <span className="small muted" style={{ display: "block", fontWeight: 400 }}>
                {hint}
              </span>
            </button>
          </form>
        ))}
      </div>

      <details style={{ marginTop: 16 }}>
        <summary className="small muted" style={{ cursor: "pointer" }}>
          Or sign in manually
        </summary>
        <form method="post" action="/api/auth/login" style={{ marginTop: 10 }}>
          <input type="hidden" name="next" value={next} />
          <input type="hidden" name="csrf" value={csrf} />
          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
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
          <div className="row" style={{ marginTop: 14 }}>
            <button type="submit">Sign in</button>
          </div>
        </form>
      </details>

      <p className="muted small" style={{ marginTop: 14 }}>
        All demo accounts share the password <code>aog-demo</code>.
      </p>
    </section>
  );
}
