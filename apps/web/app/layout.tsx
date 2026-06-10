import type { Metadata } from "next";
import Link from "next/link";
import { NavLinks } from "./nav-links";
import "./globals.css";

export const metadata: Metadata = {
  title: "AOG Procurement & Logistics",
  description: "AOG-first procurement & logistics for a HEMS operator",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site">
          <h1>
            <Link href="/">AOG Procurement &amp; Logistics</Link>
          </h1>
          <NavLinks />
          <span className="tag">HEMS operator · Phases 0–4</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
