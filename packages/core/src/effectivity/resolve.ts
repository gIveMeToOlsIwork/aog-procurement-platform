/**
 * Part effectivity — the IPC's central question: does THIS part number apply to
 * THIS airframe, and if not, which PN does?
 *
 * Effectivity is why the part number in the manual is not always the part
 * number to order. An OEM part is effective for a range of serials, or only
 * before/after a service bulletin is embodied; a mod can swap the applicable PN
 * mid-fleet. So the same failed component on two tails of the same model can
 * need two different PNs. Getting this wrong grounds an aircraft twice — you
 * order, wait, receive, and the part doesn't fit the configuration. It is the
 * work an AMT and an OEM field rep do together against the IPC; this encodes the
 * common cases (model family, MSN range, SB-triggered supersession).
 *
 * Pure and DB-free: it takes plain shapes, never mutates, and RECOMMENDS the
 * applicable PN + flags mismatches. A human still commits — the platform never
 * silently re-orders a different part than the one requested.
 */
import type { AircraftConfig, PartEffectivity, EffectivityVerdict } from "./types.ts";

export function resolveEffectivity(
  ac: AircraftConfig,
  part: PartEffectivity,
): EffectivityVerdict {
  const reasons: string[] = [];

  // 1. Model family. A PN scoped to a family does not apply to another.
  const modelOk = part.appliesModel == null || part.appliesModel === ac.model;
  if (!modelOk) {
    reasons.push(`${part.partNumber} is effective for ${part.appliesModel}, not ${ac.model}.`);
  }

  // 2. MSN range (inclusive). An MSN-limited PN can't be confirmed for an
  //    airframe whose serial is unknown — fail closed rather than assume.
  let msnOk = true;
  if (part.msnFrom != null || part.msnTo != null) {
    if (ac.msn == null) {
      msnOk = false;
      reasons.push(`${part.partNumber} has an MSN-limited effectivity but this airframe's MSN is unknown.`);
    } else if ((part.msnFrom != null && ac.msn < part.msnFrom) || (part.msnTo != null && ac.msn > part.msnTo)) {
      msnOk = false;
      const range = `${part.msnFrom ?? "…"}–${part.msnTo ?? "…"}`;
      reasons.push(`${part.partNumber} is effective for MSN ${range}; this airframe is MSN ${ac.msn}.`);
    }
  }

  // 3. Supersession — only meaningful once the part is at least the right model.
  //    A wrong-model part gets NO PN recommendation: its supersession is of the
  //    same wrong family and would be just as inapplicable, so recommending it
  //    would send an AMT after another part this airframe can't take.
  let superseded = false;
  if (modelOk) {
    const triggerEmbodied =
      part.supersedeTriggerSb == null || ac.embodiedSbs.includes(part.supersedeTriggerSb);
    superseded = part.supersededByPn != null && triggerEmbodied;
    if (superseded) {
      const because = part.supersedeTriggerSb ? ` (post ${part.supersedeTriggerSb}, embodied)` : "";
      reasons.push(`Superseded by ${part.supersededByPn}${because} — order the current PN.`);
    } else if (part.supersededByPn != null && part.supersedeTriggerSb != null) {
      // A conditional supersession that does NOT apply here is worth stating, so
      // an AMT doesn't "helpfully" order the newer PN a pre-SB airframe can't take.
      reasons.push(
        `A supersession to ${part.supersededByPn} exists but applies only post ${part.supersedeTriggerSb} (not embodied here).`,
      );
    }
  }

  // The PN to order for this airframe: the superseding PN when superseded, else
  // the requested PN. When !applies AND applicablePn === requestedPn, there is
  // no known alternative (out of effectivity) — the caller must not tell anyone
  // to "order" it; check `applies` / `superseded` to distinguish the cases.
  const applicablePn = superseded ? part.supersededByPn! : part.partNumber;
  // The requested PN is the one to order only if it is in effectivity for this
  // model + MSN AND not superseded away for this airframe.
  const applies = modelOk && msnOk && !superseded;

  if (applies && reasons.length === 0) {
    reasons.push(
      `${part.partNumber} is applicable to ${ac.model}${ac.msn != null ? ` MSN ${ac.msn}` : ""}.`,
    );
  }

  return { requestedPn: part.partNumber, applicablePn, applies, superseded, reasons };
}
