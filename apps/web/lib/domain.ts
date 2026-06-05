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
