# AOG Procurement & Logistics — production image.
#
# Multi-stage: deps (npm ci) -> build (prisma generate + next build, standalone)
# -> runner (slim runtime, no dev deps). The build stage flips the Prisma
# datasource provider to postgresql (scripts/set-db-provider.mjs) — SQLite is
# the zero-setup dev default, Postgres is the deployment target.
#
# Build:  docker build -t aog-platform .
# Run:    see docker-compose.yml (web + postgres + one-shot schema push)

# --- deps: install the full workspace once, cached by lockfile ---------------
FROM node:20-slim AS deps
WORKDIR /app
# openssl BEFORE npm ci: the Prisma engine download runs platform detection
# during install — without libssl it caches the wrong (1.1.x) engine and
# `prisma generate` later re-downloads mid-build (breaks offline/proxied CI).
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
RUN npm ci

# --- build: generate the Postgres Prisma client, compile Next standalone -----
FROM node:20-slim AS build
WORKDIR /app
# Above COPY . . so the apt layer survives source changes.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Deployment targets Postgres; the provider must be a literal in the schema.
RUN node scripts/set-db-provider.mjs postgresql
# PrismaClient is constructed at module load in lib/db.ts; give the build a
# placeholder URL (never connected to — every page is dynamic, no build-time queries).
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
RUN npx prisma generate
RUN npm run build

# --- runner: standalone server + static assets, nothing else ----------------
FROM node:20-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/* \
  && groupadd --system nodejs && useradd --system --gid nodejs nextjs

# Standalone bundle (server.js + pruned node_modules, incl. generated Prisma
# client). Tracing root is the workspace root, so the bundle mirrors the repo
# layout: server.js sits at apps/web/server.js inside the bundle.
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
# Static assets and public files are served by the standalone server from
# fixed relative paths — they are not part of the traced bundle.
COPY --from=build --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public

USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "apps/web/server.js"]
