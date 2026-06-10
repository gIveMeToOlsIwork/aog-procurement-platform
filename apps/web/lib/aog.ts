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
