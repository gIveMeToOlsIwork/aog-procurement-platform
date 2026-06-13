// Verify OpenSky OAuth2 credentials end-to-end, outside the web app.
//
// Reads OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET from .env (or the
// environment), exchanges them for a token, then queries state vectors for
// every icao24 in prisma/data/real-fleet.json. Prints remaining API credits
// from the X-Rate-Limit-Remaining header.
//
// Run: node scripts/opensky-probe.mjs

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Minimal .env loader — only fills vars not already set in the environment.
try {
  for (const line of readFileSync(`${root}.env`, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"#]*?)"?\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
} catch {
  /* no .env — rely on the environment */
}

const id = process.env.OPENSKY_CLIENT_ID;
const secret = process.env.OPENSKY_CLIENT_SECRET;
if (!id || !secret) {
  console.error("OPENSKY_CLIENT_ID / OPENSKY_CLIENT_SECRET not set (see .env.example).");
  process.exit(1);
}

console.log(`Token exchange as ${id} ...`);
const tokenRes = await fetch(
  "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token",
  {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  },
);
if (!tokenRes.ok) {
  console.error(`FAILED: ${tokenRes.status} ${tokenRes.statusText}`);
  console.error(await tokenRes.text());
  process.exit(1);
}
const { access_token, expires_in } = await tokenRes.json();
console.log(`OK — token valid ${Math.round(expires_in / 60)} min\n`);

const fleet = JSON.parse(readFileSync(`${root}prisma/data/real-fleet.json`, "utf8")).aircraft;
const tracked = fleet.filter((a) => a.icao24);
const params = new URLSearchParams();
for (const a of tracked) params.append("icao24", a.icao24);

console.log(`Querying states for ${tracked.length} aircraft ...`);
const statesRes = await fetch(`https://opensky-network.org/api/states/all?${params}`, {
  headers: { Authorization: `Bearer ${access_token}` },
});
console.log(`HTTP ${statesRes.status} — credits remaining: ${statesRes.headers.get("x-rate-limit-remaining") ?? "?"}\n`);
if (!statesRes.ok) {
  console.error(await statesRes.text());
  process.exit(1);
}

const { states } = await statesRes.json();
const byIcao = new Map((states ?? []).map((s) => [s[0], s]));
for (const a of tracked) {
  const s = byIcao.get(a.icao24);
  if (!s) {
    console.log(`  ${a.tailNumber} (${a.icao24})  — not transmitting (normal when parked)`);
  } else {
    const [, callsign, , , , lng, lat, altM, onGround, velMs] = s;
    const pos = lat != null ? `${lat.toFixed(3)},${lng.toFixed(3)}` : "no position";
    const alt = onGround ? "on ground" : altM != null ? `${Math.round(altM * 3.28084)} ft` : "alt ?";
    const spd = velMs != null ? `${Math.round(velMs * 1.943844)} kt` : "";
    console.log(`  ${a.tailNumber} (${a.icao24})  LIVE ${callsign?.trim() || ""} ${pos} ${alt} ${spd}`);
  }
}
console.log("\nCredentials work. The web app will pick them up from .env automatically.");
