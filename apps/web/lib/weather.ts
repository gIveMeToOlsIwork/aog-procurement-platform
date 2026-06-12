/**
 * Live base weather via the National Weather Service API (api.weather.gov).
 *
 * Free, keyless, US-coverage — exactly right for a PNW HEMS operator. Weather
 * is operationally first-class in HEMS: launch decisions are weather-gated, so
 * the ops dashboard shows current conditions + a derived flight category per
 * base (VFR / MVFR / IFR / LIFR — the standard ceiling+visibility buckets).
 *
 * NWS flow (each step cached via Next's fetch cache):
 *   /points/{lat},{lon}            -> nearest station list URL   (stable: 1 day)
 *   {observationStations}          -> first station id           (stable: 1 day)
 *   /stations/{id}/observations/latest -> current conditions     (5 minutes)
 *
 * Failures (NWS is occasionally flaky) degrade to null — the UI renders
 * "wx unavailable" rather than blocking the dashboard.
 */

// NWS asks API consumers to identify themselves via User-Agent.
const UA = "aog-logistics-platform (HEMS ops dashboard; demo project)";

const fetchJson = async (url: string, revalidateSeconds: number): Promise<any | null> => {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/geo+json" },
      next: { revalidate: revalidateSeconds },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
};

export type FlightCategory = "VFR" | "MVFR" | "IFR" | "LIFR";

export interface BaseWeather {
  stationId: string;
  /** Plain-language conditions, e.g. "Mostly Cloudy". */
  conditions: string;
  tempC: number | null;
  windKt: number | null;
  windDirDeg: number | null;
  visibilitySM: number | null;
  /** Lowest broken/overcast layer in feet AGL; null = unlimited/unknown. */
  ceilingFt: number | null;
  category: FlightCategory | null;
}

/**
 * Standard flight-category buckets from ceiling (ft) and visibility (SM).
 * The worse of the two wins; null inputs are treated as unlimited (a missing
 * ceiling is normal in clear air) so we only degrade on evidence.
 */
const flightCategory = (ceilingFt: number | null, visibilitySM: number | null): FlightCategory => {
  const ceil = ceilingFt ?? Infinity;
  const vis = visibilitySM ?? Infinity;
  if (ceil < 500 || vis < 1) return "LIFR";
  if (ceil < 1000 || vis < 3) return "IFR";
  if (ceil <= 3000 || vis <= 5) return "MVFR";
  return "VFR";
};

const M_PER_SM = 1609.344;

/** Current observed weather near a point, or null when NWS can't supply it. */
export async function getBaseWeather(lat: number, lng: number): Promise<BaseWeather | null> {
  const point = await fetchJson(
    `https://api.weather.gov/points/${lat.toFixed(4)},${lng.toFixed(4)}`,
    86_400,
  );
  const stationsUrl = point?.properties?.observationStations;
  if (!stationsUrl) return null;

  const stations = await fetchJson(stationsUrl, 86_400);
  const stationId: string | undefined = stations?.features?.[0]?.properties?.stationIdentifier;
  if (!stationId) return null;

  const obs = await fetchJson(
    `https://api.weather.gov/stations/${stationId}/observations/latest`,
    300,
  );
  const p = obs?.properties;
  if (!p) return null;

  // Lowest broken/overcast layer = the ceiling (scattered/few don't count).
  let ceilingFt: number | null = null;
  for (const layer of p.cloudLayers ?? []) {
    const amount = layer?.amount;
    const baseM = layer?.base?.value;
    if ((amount === "BKN" || amount === "OVC") && typeof baseM === "number") {
      const ft = Math.round(baseM * 3.28084);
      if (ceilingFt === null || ft < ceilingFt) ceilingFt = ft;
    }
  }

  const visM = p.visibility?.value;
  const visibilitySM = typeof visM === "number" ? Math.round((visM / M_PER_SM) * 10) / 10 : null;
  const windMs = p.windSpeed?.value; // NWS reports km/h despite the field name... unit is in unitCode
  const windKt =
    typeof windMs === "number"
      ? Math.round(p.windSpeed.unitCode === "wmoUnit:km_h-1" ? windMs * 0.539957 : windMs * 1.943844)
      : null;

  return {
    stationId,
    conditions: p.textDescription || "—",
    tempC: typeof p.temperature?.value === "number" ? Math.round(p.temperature.value) : null,
    windKt,
    windDirDeg: typeof p.windDirection?.value === "number" ? Math.round(p.windDirection.value) : null,
    visibilitySM,
    ceilingFt,
    category: flightCategory(ceilingFt, visibilitySM),
  };
}
