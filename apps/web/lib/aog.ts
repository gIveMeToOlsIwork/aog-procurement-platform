/**
 * Shared AOG status presentation, used by every surface that renders an event
 * badge (overview, /aog list) so the urgency rules can't drift between them.
 */

/** Badge tint for an AOG event status. */
export function statusClass(status: string): string {
  if (status === "RESOLVED") return "ok";
  if (status === "OPEN" || status === "SOURCING") return "aog";
  return "warn";
}

/** Aircraft down with no part secured yet — the badge earns its heartbeat. */
export const isUrgent = (status: string): boolean => status === "OPEN" || status === "SOURCING";

/** Compact duration like "2d 4h" / "3h 12m" / "47m" / "<1m" from a millisecond span. */
function humanizeMs(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return "<1m";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/**
 * Humanized time an aircraft has been (or was) on the ground — the headline
 * HEMS metric. Spans declaredAt → resolvedAt, or declaredAt → now while the
 * event is still open. Pages are force-dynamic (re-rendered per request), so a
 * server-rendered string is accurate enough without a live client clock.
 */
export function groundedFor(
  declaredAt: Date,
  resolvedAt: Date | null = null,
  now: Date = new Date(),
): string {
  return humanizeMs((resolvedAt ?? now).getTime() - declaredAt.getTime());
}

export interface SlaVerdict {
  label: string;
  tone: "ok" | "warn" | "aog";
  detail: string;
}

/**
 * Judge a dispatch leg against its SLA commitment (`promisedBy`), purely from
 * already-loaded fields. Returns null when no commitment was made. Delivered
 * legs compare `deliveredAt` to the promise (on time / late); in-flight legs
 * flag a projected breach when the live ETA already exceeds the promise. This
 * closes the loop between the fleet-wide on-time KPI and the single leg a
 * dispatcher is watching.
 */
export function slaVerdict(
  promisedBy: Date | null,
  deliveredAt: Date | null,
  etaAt: Date | null,
  now: Date = new Date(),
): SlaVerdict | null {
  if (!promisedBy) return null;
  if (deliveredAt) {
    const delta = deliveredAt.getTime() - promisedBy.getTime();
    return delta <= 0
      ? { label: "on time", tone: "ok", detail: `${humanizeMs(-delta)} early` }
      : { label: "late", tone: "aog", detail: `${humanizeMs(delta)} late` };
  }
  const ref = etaAt ?? now;
  if (ref.getTime() > promisedBy.getTime()) {
    return {
      label: "projected late",
      tone: "warn",
      detail: `ETA ${humanizeMs(ref.getTime() - promisedBy.getTime())} past promise`,
    };
  }
  return { label: "on track", tone: "ok", detail: `due ${promisedBy.toLocaleString()}` };
}

/**
 * One chain-of-custody entry as persisted in `DispatchJob.custodyLog` — the
 * shape `advanceDispatch` (in @aog/core) appends on each hand-off.
 */
export interface CustodyEntry {
  at: string;
  holder: string;
  note?: string;
}

/**
 * Parse a `DispatchJob.custodyLog` into entries, never throwing. custodyLog is
 * a free TEXT column, so a partial write, a manual DB edit, or a schema change
 * can leave it non-JSON or non-array. Both readers — the AOG detail render and
 * the advanceShipment mutation — degrade to an empty trail rather than 500 the
 * busiest operational page or wedge the dispatch-advance action; advanceDispatch
 * simply appends to a fresh array, so `[]` is a correct fallback.
 */
export function parseCustody(raw: string | null | undefined): CustodyEntry[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
