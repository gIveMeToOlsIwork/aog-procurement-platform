/**
 * Run with: node --experimental-strip-types --test  (Node 22+)
 * Pure unit tests for effectivity resolution — no IO, no Prisma.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveEffectivity } from "../src/effectivity/resolve.ts";
import type { AircraftConfig, PartEffectivity } from "../src/effectivity/types.ts";

const pitchlink: PartEffectivity = {
  partNumber: "H135-TR-PITCHLINK",
  appliesModel: "H135",
  msnFrom: null,
  msnTo: null,
  supersededByPn: "H135-TR-PITCHLINK-B",
  supersedeTriggerSb: "ASB-EC135-65A-012",
  effectivityNote: "H135 · superseded post ASB-65A-012",
};

test("conditional supersession applies only where the SB is embodied", () => {
  const embodied: AircraftConfig = { model: "H135", msn: 1114, embodiedSbs: ["ASB-EC135-65A-012"] };
  const v = resolveEffectivity(embodied, pitchlink);
  assert.equal(v.superseded, true);
  assert.equal(v.applicablePn, "H135-TR-PITCHLINK-B");
  assert.equal(v.applies, false, "requested PN is not the one to order once superseded");
});

test("same part on a tail without the SB embodied stays on the original PN", () => {
  const notEmbodied: AircraftConfig = { model: "H135", msn: 21, embodiedSbs: [] };
  const v = resolveEffectivity(notEmbodied, pitchlink);
  assert.equal(v.superseded, false);
  assert.equal(v.applicablePn, "H135-TR-PITCHLINK");
  assert.equal(v.applies, true);
  assert.match(v.reasons.join(" "), /applies only post ASB-EC135-65A-012/);
});

test("a model-scoped PN is not applicable to another model", () => {
  const h145: AircraftConfig = { model: "H145", msn: 20219, embodiedSbs: [] };
  const v = resolveEffectivity(h145, pitchlink);
  assert.equal(v.applies, false);
  assert.match(v.reasons.join(" "), /effective for H135, not H145/);
});

test("MSN range gates effectivity", () => {
  const early: PartEffectivity = {
    partNumber: "X-EARLY",
    appliesModel: "H135",
    msnFrom: 1,
    msnTo: 500,
    supersededByPn: null,
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  assert.equal(resolveEffectivity({ model: "H135", msn: 300, embodiedSbs: [] }, early).applies, true);
  const late = resolveEffectivity({ model: "H135", msn: 1114, embodiedSbs: [] }, early);
  assert.equal(late.applies, false);
  assert.match(late.reasons.join(" "), /MSN 1–500; this airframe is MSN 1114/);
});

test("unconditional supersession always applies", () => {
  const part: PartEffectivity = {
    partNumber: "OLD",
    appliesModel: null,
    msnFrom: null,
    msnTo: null,
    supersededByPn: "NEW",
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  const v = resolveEffectivity({ model: "H135", msn: 1, embodiedSbs: [] }, part);
  assert.equal(v.superseded, true);
  assert.equal(v.applicablePn, "NEW");
});

test("an MSN-limited part with unknown MSN is flagged, not silently passed", () => {
  const part: PartEffectivity = {
    partNumber: "X",
    appliesModel: null,
    msnFrom: 1,
    msnTo: 500,
    supersededByPn: null,
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  const v = resolveEffectivity({ model: "H135", msn: null, embodiedSbs: [] }, part);
  assert.equal(v.applies, false);
  assert.match(v.reasons.join(" "), /MSN is unknown/);
});

test("a clean, unrestricted part reports it applies", () => {
  const part: PartEffectivity = {
    partNumber: "GEN-HYD-FILTER",
    appliesModel: null,
    msnFrom: null,
    msnTo: null,
    supersededByPn: null,
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  const v = resolveEffectivity({ model: "H135", msn: 1114, embodiedSbs: [] }, part);
  assert.equal(v.applies, true);
  assert.equal(v.applicablePn, "GEN-HYD-FILTER");
  assert.match(v.reasons.join(" "), /applicable to H135 MSN 1114/);
});

test("an out-of-model part offers NO alternative (applicablePn == requested), not a wrong-model supersession", () => {
  const h145part: PartEffectivity = {
    partNumber: "H145-PART",
    appliesModel: "H145",
    msnFrom: null,
    msnTo: null,
    supersededByPn: "H145-PART-B", // would be equally inapplicable on an H135
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  const v = resolveEffectivity({ model: "H135", msn: 100, embodiedSbs: [] }, h145part);
  assert.equal(v.applies, false);
  assert.equal(v.superseded, false, "a supersession is moot on the wrong model");
  assert.equal(v.applicablePn, "H145-PART", "no alternative → applicablePn stays the requested PN");
});

test("an out-of-MSN part with no supersession offers no alternative", () => {
  const part: PartEffectivity = {
    partNumber: "X-EARLY",
    appliesModel: "H135",
    msnFrom: 1,
    msnTo: 500,
    supersededByPn: null,
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  const v = resolveEffectivity({ model: "H135", msn: 1114, embodiedSbs: [] }, part);
  assert.equal(v.applies, false);
  assert.equal(v.applicablePn, "X-EARLY");
});

test("MSN range bounds are inclusive", () => {
  const p: PartEffectivity = {
    partNumber: "P",
    appliesModel: null,
    msnFrom: 100,
    msnTo: 200,
    supersededByPn: null,
    supersedeTriggerSb: null,
    effectivityNote: null,
  };
  assert.equal(resolveEffectivity({ model: "H135", msn: 100, embodiedSbs: [] }, p).applies, true);
  assert.equal(resolveEffectivity({ model: "H135", msn: 200, embodiedSbs: [] }, p).applies, true);
  assert.equal(resolveEffectivity({ model: "H135", msn: 99, embodiedSbs: [] }, p).applies, false);
  assert.equal(resolveEffectivity({ model: "H135", msn: 201, embodiedSbs: [] }, p).applies, false);
});
