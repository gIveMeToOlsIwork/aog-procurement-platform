/**
 * Core domain value types, framework-agnostic.
 *
 * STATUS: scaffold. These mirror prisma/schema.prisma and docs/ARCHITECTURE.md.
 * They are the shared vocabulary used by the procurement core and the
 * fulfillment layer. No behavior implemented yet.
 */

/** Airworthiness condition of a physical part instance. */
export type ConditionCode = "NEW" | "SV" | "OH" | "AR";

/** Airworthiness certificate backing a part. An uncertified part is not installable. */
export type CertType = "FAA_8130_3" | "EASA_FORM_1" | "OEM_COC";

/** What kind of seller a quote comes from. */
export type SupplierKind = "OEM" | "DISTRIBUTOR" | "BROKER";

export type Priority = "AOG" | "CRITICAL" | "ROUTINE";

/** Every delivery method is one of these — autonomy is "just another provider". */
export type ProviderKind =
  | "manual_courier"
  | "hot_shot"
  | "dedicated_flight"
  | "autonomous_ev" // autonomy: operational in approved jurisdictions (Phase 3)
  | "drone"; // autonomy: operational in BVLOS-approved jurisdictions (Phase 3)

/** A geographic point, used for routing/last-mile to (often rural) bases. */
export interface GeoPoint {
  lat: number;
  lng: number;
}

/** The thing being moved, with the airworthiness facts a courier must preserve. */
export interface PartShipmentSpec {
  partNumber: string;
  quantity: number;
  condition: ConditionCode;
  serialNumber?: string;
  certType?: CertType;
  certRef?: string;
  /** Approximate weight (kg) — gates which providers (e.g. drone payload) qualify. */
  weightKg?: number;
  /**
   * Dangerous goods? Bars the unattended autonomous modes (drone, autonomous
   * EV): a drone cannot carry DG, and an autonomous vehicle has no human
   * custodian to manage a DG incident. Human-attended ground (courier, hot-shot)
   * and cargo charter remain available.
   */
  hazmat?: boolean;
}
