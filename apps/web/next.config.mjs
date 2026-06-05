/** @type {import('next').NextConfig} */
const nextConfig = {
  // The repo root holds the Prisma schema and lockfile; tell Next where the
  // workspace root is so file tracing works from apps/web.
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname,
};

export default nextConfig;
