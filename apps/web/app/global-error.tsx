"use client";

/**
 * Last-resort boundary for errors thrown in the root layout itself — where the
 * normal error.tsx can't render because it lives *inside* that layout. Next
 * requires this file to supply its own <html>/<body>. Kept dependency- and
 * stylesheet-free so it still renders even if globals.css failed to load.
 */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", padding: 48, textAlign: "center" }}>
        <h2>Something went wrong</h2>
        <p>The application hit an unexpected error.</p>
        <button onClick={reset}>Try again</button>
      </body>
    </html>
  );
}
