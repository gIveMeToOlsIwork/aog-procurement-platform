// Allowed values for the String-typed status/code fields in prisma/schema.prisma.
//
// SQLite can't store Prisma enums, so these constant unions are the canonical
// runtime vocabulary for the web app. (The framework-agnostic design copy lives
// in packages/core/src/domain/types.ts; Phase 1 can unify the two.)

export const CONDITION_CODES = ["NEW", "SV", "OH", "AR"] as const;
export type ConditionCode = (typeof CONDITION_CODES)[number];

export const CERT_TYPES = ["FAA_8130_3", "EASA_FORM_1", "OEM_COC"] as const;
export type CertType = (typeof CERT_TYPES)[number];

export const PRIORITIES = ["AOG", "CRITICAL", "ROUTINE"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const AOG_STATUSES = [
  "OPEN",
  "SOURCING",
  "IN_TRANSIT",
  "PART_RECEIVED",
  "RESOLVED",
  "CANCELLED",
] as const;
export type AogStatus = (typeof AOG_STATUSES)[number];

// Human-friendly labels for display.
export const CONDITION_LABELS: Record<ConditionCode, string> = {
  NEW: "New",
  SV: "Serviceable",
  OH: "Overhauled",
  AR: "As removed",
};

export const CERT_LABELS: Record<CertType, string> = {
  FAA_8130_3: "FAA 8130-3",
  EASA_FORM_1: "EASA Form 1",
  OEM_COC: "OEM Certificate of Conformance",
};

// --- Logistics / dispatch (Phase 1) ---------------------------------------
// The DB stores dispatch state/provider as UPPER_SNAKE strings; @aog/core works
// in lower_snake. These map between the two and provide display labels.

export const PROVIDER_LABELS: Record<string, string> = {
  MANUAL_COURIER: "Manual courier",
  HOT_SHOT: "Hot-shot driver",
  DEDICATED_FLIGHT: "Dedicated flight",
  AUTONOMOUS_EV: "Autonomous EV",
  DRONE: "Drone",
};

export const DISPATCH_STATUS_LABELS: Record<string, string> = {
  QUOTED: "Quoted",
  DISPATCHED: "Dispatched",
  IN_TRANSIT: "In transit",
  DELIVERED: "Delivered",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

// --- Sourcing (Phase 2) ----------------------------------------------------
// Where a quote came from: an internal supplier, or an external AOG parts
// network queried via @aog/core's supplier connectors.

export const QUOTE_SOURCE_LABELS: Record<string, string> = {
  internal: "Internal",
  ils_network: "ILS Network",
  partsbase: "PartsBase",
};

/** core (lower_snake) -> DB (UPPER_SNAKE) */
export const toDbToken = (s: string): string => s.toUpperCase();
/** DB (UPPER_SNAKE) -> core (lower_snake) */
export const fromDbToken = (s: string): string => s.toLowerCase();
