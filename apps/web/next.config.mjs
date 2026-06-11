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
};

export default nextConfig;
