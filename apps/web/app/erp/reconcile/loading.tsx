/**
 * Route-level loading UI for /erp/reconcile — shown during navigation before the
 * page shell paints. The page then streams the slow per-document ERP read-backs
 * behind its own <Suspense> boundary, so this is just the first-paint affordance.
 */
export default function Loading() {
  return (
    <div className="card muted" style={{ marginTop: 14 }}>
      Loading reconciliation…
    </div>
  );
}
