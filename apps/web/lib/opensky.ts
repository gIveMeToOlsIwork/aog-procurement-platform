/**
 * Live fleet positions via the OpenSky Network REST API.
 *
 * OpenSky retired basic auth in 2025 — access is now OAuth2 client
 * credentials. Create an API client on the account page
 * (opensky-network.org/my-opensky/account), then set OPENSKY_CLIENT_ID and
 * OPENSKY_CLIENT_SECRET. Unset env vars keep the integration gated — no
 * outbound calls, the dashboard renders without live positions (same pattern
 * as the ERPNext mirror).
 *
 * Aircraft are keyed by icao24, the Mode S transponder hex from the FAA
 * registry (captured by scripts/ingest/faa-fleet.mjs into real-fleet.json).
 * HEMS helicopters fly short legs, so most of the fleet being absent from the
 * response is the normal case: no state = not currently transmitting, not an
 * error.
 *
 * Credits: a free account gets 4,000/day; an icao24-filtered states query
 * costs 1. The 30s fetch cache keeps a busy dashboard well under the cap.
 */

import fleet from "../../../prisma/data/real-fleet.json";

const TOKEN_URL =
  "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const STATES_URL = "https://opensky-network.org/api/states/all";

const icaoByTail = new Map<string, string>(
  fleet.aircraft
    .filter((a): a is typeof a & { icao24: string } => typeof a.icao24 === "string")
    .map((a) => [a.tailNumber, a.icao24.toLowerCase()]),
);

export interface LiveState {
  icao24: string;
  /** ATC callsign as broadcast (often the tail number for HEMS), trimmed. */
  callsign: string | null;
  lat: number;
  lng: number;
  /** Barometric altitude in feet; null on the ground. */
  altitudeFt: number | null;
  onGround: boolean;
  groundSpeedKt: number | null;
  trackDeg: number | null;
  verticalRateFpm: number | null;
  /** Unix seconds of the last received message. */
  lastContact: number;
}

// Tokens last 30 minutes; refresh a minute early. Module-scope cache is per
// server process, which is exactly the granularity we want.
let cachedToken: { token: string; expiresAt: number } | null = null;

const getToken = async (): Promise<string | null> => {
  const clientId = process.env.OPENSKY_CLIENT_ID;
  const clientSecret = process.env.OPENSKY_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;

  try {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (typeof json?.access_token !== "string") return null;
    cachedToken = {
      token: json.access_token,
      expiresAt: Date.now() + (Number(json.expires_in ?? 1800) - 60) * 1000,
    };
    return cachedToken.token;
  } catch {
    return null;
  }
};

const M_TO_FT = 3.28084;
const MS_TO_KT = 1.943844;

/**
 * Current state vectors for the given tail numbers, keyed by tail number.
 * Tails with no icao24 mapping or not currently transmitting are simply
 * absent. Returns an empty map when the integration is gated or no tail has
 * an icao24 mapping — genuine "nobody transmitting". Returns null when
 * OpenSky itself failed (auth, HTTP error, or network) so callers can tell a
 * broken integration apart from a quiet sky; never throws or blocks.
 */
export async function getFleetStates(
  tailNumbers: string[],
): Promise<Map<string, LiveState> | null> {
  const live = new Map<string, LiveState>();

  // Gated (env unset) is not a failure — report the honest empty sky.
  if (!process.env.OPENSKY_CLIENT_ID || !process.env.OPENSKY_CLIENT_SECRET) return live;

  const wanted = new Map<string, string>(); // icao24 -> tailNumber
  for (const tail of tailNumbers) {
    const icao = icaoByTail.get(tail);
    if (icao) wanted.set(icao, tail);
  }
  if (wanted.size === 0) return live;

  const token = await getToken();
  if (!token) return null; // env is set, so a missing token means auth failed

  const params = new URLSearchParams();
  for (const icao of wanted.keys()) params.append("icao24", icao);

  try {
    const res = await fetch(`${STATES_URL}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      next: { revalidate: 30 },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      if (res.status === 401) cachedToken = null; // token revoked early — refetch next call
      return null;
    }
    const json = await res.json();
    for (const s of json?.states ?? []) {
      // Positional array per the API docs: [icao24, callsign, origin_country,
      // time_position, last_contact, lon, lat, baro_alt_m, on_ground,
      // velocity_ms, true_track, vertical_rate_ms, ...]
      const [icao24, callsign, , , lastContact, lng, lat, baroAltM, onGround, velMs, track, vRateMs] = s;
      const tail = wanted.get(icao24);
      if (!tail || typeof lat !== "number" || typeof lng !== "number") continue;
      live.set(tail, {
        icao24,
        callsign: typeof callsign === "string" && callsign.trim() ? callsign.trim() : null,
        lat,
        lng,
        altitudeFt: typeof baroAltM === "number" ? Math.round(baroAltM * M_TO_FT) : null,
        onGround: Boolean(onGround),
        groundSpeedKt: typeof velMs === "number" ? Math.round(velMs * MS_TO_KT) : null,
        trackDeg: typeof track === "number" ? Math.round(track) : null,
        verticalRateFpm: typeof vRateMs === "number" ? Math.round(vRateMs * M_TO_FT * 60) : null,
        lastContact: typeof lastContact === "number" ? lastContact : 0,
      });
    }
  } catch {
    // network failure → null, so callers don't mistake an outage for a quiet sky
    return null;
  }
  return live;
}
