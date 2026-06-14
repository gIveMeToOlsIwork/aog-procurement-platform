/**
 * Styled 404 — reached by notFound() (e.g. an unknown AOG id) and any unmatched
 * route. Without this, Next serves its default unstyled white page with no way
 * back, which is disorienting in an incident tool. Server component; no JS.
 */
import Link from "next/link";

export default function NotFound() {
  return (
    <section className="card" style={{ maxWidth: 520, margin: "48px auto", textAlign: "center" }}>
      <h2 style={{ marginTop: 0 }}>Page not found</h2>
      <p className="muted">That page doesn&apos;t exist or has moved.</p>
      <p style={{ marginTop: 16 }}>
        <Link href="/">← Back to the overview</Link>
      </p>
    </section>
  );
}
