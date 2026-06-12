// Dev-server launcher: `npm run dev` lands here.
//
// Why it exists: this machine (like many Windows dev boxes) has TLS-inspecting
// software whose root certificate lives in the Windows cert store but not in
// Node's bundled Mozilla CA list — so server-side fetch() to any HTTPS API
// (NWS weather, future connectors) dies with UNABLE_TO_VERIFY_LEAF_SIGNATURE.
// Node 22.15+ can trust the OS store via --use-system-ca; we inject it through
// NODE_OPTIONS so it reaches Next's node process, and only when the running
// Node actually supports the flag (harmless no-op environments otherwise).

import { spawn } from "node:child_process";

const supportsSystemCa = process.allowedNodeEnvironmentFlags.has("--use-system-ca");
const env = { ...process.env };
if (supportsSystemCa && !(env.NODE_OPTIONS ?? "").includes("--use-system-ca")) {
  env.NODE_OPTIONS = [env.NODE_OPTIONS, "--use-system-ca"].filter(Boolean).join(" ");
}

const child = spawn("npm", ["--workspace", "apps/web", "run", "dev"], {
  stdio: "inherit",
  env,
  shell: process.platform === "win32", // npm is npm.cmd on Windows
});
child.on("exit", (code) => process.exit(code ?? 0));
