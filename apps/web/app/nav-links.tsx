"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Header navigation with an active-page highlight. The only client component
 * in the shell — everything else stays server-rendered; this exists solely
 * because the active state needs the current pathname.
 */
const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/aog", label: "AOG events" },
  { href: "/planning", label: "Planning" },
  { href: "/analytics", label: "Analytics" },
  { href: "/erp", label: "ERP" },
];

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="nav" aria-label="Primary">
      {LINKS.map(({ href, label }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={active ? "active" : undefined}
            aria-current={active ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
