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
