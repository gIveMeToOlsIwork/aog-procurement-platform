import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The repo root holds the Prisma schema and lockfile; tell Next where the
  // workspace root is so file tracing works from apps/web. fileURLToPath (not
  // URL.pathname) so the path is valid on Windows too ("C:\..." not "/C:/...").
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  // @aog/core ships TypeScript source (the framework-agnostic domain layer);
  // let Next transpile it rather than expecting prebuilt JS.
  transpilePackages: ["@aog/core"],
  // Self-contained server bundle (.next/standalone) — the Docker runner stage
  // copies just this plus static assets, no node_modules install in the image.
  output: "standalone",
  // Tunnel/proxy friendliness (e.g. `cloudflared tunnel --url http://localhost:3000`
  // to demo the dashboard externally). Two separate checks must both admit the
  // tunnel hostname, or the app half-works through it:
  //  - allowedDevOrigins: dev-server cross-origin protection for /_next/*
  //    assets (warning-only in Next 15, enforced in 16).
  //  - serverActions.allowedOrigins: server actions compare the browser's
  //    Origin header against the host the server believes it has
  //    (localhost:3000 behind a tunnel) — without the allowlist every mutation
  //    button fails for external visitors while pages still render.
  // Scoped to *.trycloudflare.com (ephemeral, unguessable quick-tunnel hosts),
  // not "*". Widen deliberately if the app ever sits behind a different proxy.
  allowedDevOrigins: ["*.trycloudflare.com"],
  experimental: {
    serverActions: {
      allowedOrigins: ["localhost:3000", "*.trycloudflare.com"],
    },
  },
};

export default nextConfig;
