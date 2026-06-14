"use client";

/**
 * Route-level error boundary. Keeps a thrown render/server error inside the
 * styled shell with a way out, instead of Next's default white page. We never
 * surface error.message to the operator (it can leak internals); reset() lets a
 * transient failure (e.g. a flaky Prisma read) retry without a full reload.
 *
 * One of the few client components outside the maps — Next requires error
 * boundaries to be client components so reset() can re-render on the client.
 */
import Link from "next/link";
import { useEffect } from "react";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surfaces in the server log (digest) / browser console for diagnosis.
    console.error(error);
  }, [error]);

  return (
    <section className="card" style={{ maxWidth: 520, margin: "48px auto", textAlign: "center" }}>
      <h2 style={{ marginTop: 0 }}>Something went wrong</h2>
      <p className="muted">The page hit an unexpected error. You can retry, or head back.</p>
      <div className="row" style={{ justifyContent: "center", gap: 10, marginTop: 16 }}>
        <button onClick={reset}>Try again</button>
        <Link href="/">Overview</Link>
      </div>
    </section>
  );
}
