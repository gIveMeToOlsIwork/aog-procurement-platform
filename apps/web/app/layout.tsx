import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { NavLinks } from "./nav-links";
import { getCurrentUser } from "@/lib/auth";
import "./globals.css";

export const metadata: Metadata = {
  title: "AOG Procurement & Logistics",
  description: "AOG-first procurement & logistics for a HEMS operator",
};

// Next 15 emits no viewport tag by default; without this, phones render the
// dashboard at ~980px and the responsive grids never collapse to one column.
// The dashboard is shared via tunnels onto arbitrary devices, so this matters.
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/**
 * Still a server component — but now async and request-bound: reading the
 * session cookie makes the shell dynamic. Acceptable: every dashboard under it
 * already renders from live Prisma data per request. On /login (no session)
 * getCurrentUser() is null and the header simply omits the user block.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();

  return (
    <html lang="en">
      <body>
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        <header className="site">
          <h1>
            <Link href="/">AOG Procurement &amp; Logistics</Link>
          </h1>
          <NavLinks />
          <span className="tag">HEMS operator · Phases 0–4</span>
          {user ? (
            <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
              <span className="small">{user.name}</span>
              <span className="badge">{user.role}</span>
              <form method="post" action="/api/auth/logout" style={{ margin: 0 }}>
                <button className="secondary" style={{ padding: "3px 10px", fontSize: 12 }}>
                  Log out
                </button>
              </form>
            </span>
          ) : null}
        </header>
        <main id="main-content">{children}</main>
      </body>
    </html>
  );
}
