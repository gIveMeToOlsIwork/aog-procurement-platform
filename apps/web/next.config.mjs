/** @type {import('next').NextConfig} */
const nextConfig = {
  // The repo root holds the Prisma schema and lockfile; tell Next where the
  // workspace root is so file tracing works from apps/web.
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
  // @aog/core ships TypeScript source (the framework-agnostic domain layer);
  // let Next transpile it rather than expecting prebuilt JS.
  transpilePackages: ["@aog/core"],
};

export default nextConfig;
