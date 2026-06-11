import type { Metadata } from "next";
import Link from "next/link";
import { NavLinks } from "./nav-links";
import { getCurrentUser } from "@/lib/auth";
import "./globals.css";

export const metadata: Metadata = {
  title: "AOG Procurement & Logistics",
  description: "AOG-first procurement & logistics for a HEMS operator",
};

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
        <main>{children}</main>
      </body>
    </html>
  );
}
