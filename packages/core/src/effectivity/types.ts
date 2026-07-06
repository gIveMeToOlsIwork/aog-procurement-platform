/**
 * Effectivity types — the inputs and verdict for "does THIS part number apply to
 * THIS airframe?". Framework-agnostic plain shapes; the DB↔config projection
 * lives at the web edge (apps/web/lib), never here.
 */

/** An airframe's configuration — what effectivity is resolved against. */
export interface AircraftConfig {
  /** Model family, e.g. "H135" | "H145" | "429". */
  model: string;
  /** Manufacturer serial number as an integer, or null when unknown. */
  msn: number | null;
  /** Refs of service bulletins / mods embodied on this airframe. */
  embodiedSbs: string[];
}

/** A part's effectivity attributes — which airframes it applies to. */
export interface PartEffectivity {
  partNumber: string;
  /** Model family this PN is for, or null = applies to any model. */
  appliesModel: string | null;
  /** Effective MSN range (inclusive); a null bound is unbounded on that side. */
  msnFrom: number | null;
  msnTo: number | null;
  /** Current PN that replaces this one (may be conditional — see the trigger). */
  supersededByPn: string | null;
  /** SB ref whose embodiment triggers the supersession; null = unconditional. */
  supersedeTriggerSb: string | null;
  effectivityNote: string | null;
}

/** The resolver's verdict for one (airframe, part) pair. */
export interface EffectivityVerdict {
  requestedPn: string;
  /**
   * The PN to order for this airframe: the superseding PN when `superseded`,
   * otherwise the requested PN. When `!applies` AND `applicablePn === requestedPn`
   * there is NO known alternative (out of effectivity, no superseding PN on
   * file) — do not present it as "order this"; only `superseded === true` makes
   * `applicablePn` a genuine "order instead" recommendation.
   */
  applicablePn: string;
  /** Is the requested PN the correct one to order for this airframe? */
  applies: boolean;
  /** Is it superseded (given this airframe's config) so a newer PN applies? */
  superseded: boolean;
  /** Human-readable findings — warnings first, a confirmation when clean. */
  reasons: string[];
}
