/**
 * The notional origin every dispatch fans out from.
 *
 * DispatchJob persists no origin point: at dispatch time the delivery request
 * is built as if the part ships from one central parts hub (a Spokane-ish
 * placeholder) until suppliers and warehouses carry real geo. Three call sites
 * need it — the two dispatch builders (the AOG detail page and the server
 * action) and the fleet map's leg renderer — so it lives here once rather than
 * drifting between three private copies.
 *
 * Shape note: `lat`/`lng` matches `@aog/core`'s `GeoPoint`, so the object drops
 * straight into a `DispatchRequest.origin`; `label` is for the fleet map's leg
 * tooltip. The map payload speaks `lon`, so that one caller reads `.lng` into
 * its `lon` field.
 */
export const ORIGIN_HUB = { lat: 47.6, lng: -117.4, label: "Spokane parts hub" };
