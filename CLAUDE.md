# aog-logistics-platform — AOG-first parts procurement & logistics platform for a HEMS helicopter operator

## Overview
When a helicopter is grounded (Aircraft On Ground), this platform sources the part, ranks suppliers, routes a delivery, and mirrors the financials into an ERP. It also does predictive stocking so the AOG never happens.

It is a private **npm-workspaces monorepo** (`workspaces: ["apps/*", "packages/*"]`, Node `>=20`):
- **`apps/web`** (`@aog/web`) — Next.js 15 App Router / React 19 app: dashboards, API routes, server actions, the DB/IO edge.
- **`packages/core`** (`@aog/core`) — framework-agnostic, DB-free, dependency-free TypeScript domain engine, shipped as **raw `.ts` source** (no build step) and transpiled by Next via `transpilePackages`.
- **`prisma/`** — single-file schema + seed. SQLite is the zero-setup dev default; PostgreSQL is the Docker/prod target.

Data flow: web pages/actions read **live Prisma data per request** → project rows into `@aog/core` shapes (`apps/web/lib/network.ts`, `lib/erp.ts`) → core computes (reorder, ranking, spend/SLA, ERP sync) → render. Core never touches Prisma or HTTP.

Resolved versions (use the lockfile, not manifest `^` ranges): next 15.5.19, react 19.2.7, prisma/@prisma/client 6.19.3, typescript 5.9.3, leaflet 1.9.4, react-leaflet 5.0.0. Installed Node here is v24.

## Architecture
```
apps/web/app        Next pages (server by default), API route handlers, server actions
apps/web/lib        the "edge": db.ts, auth.ts, network.ts, erp.ts, weather.ts, opensky.ts,
                    fleet-map.ts, domain.ts, aog.ts  (all Prisma/IO/projection lives here, NOT in core)
apps/web/components/maps  Leaflet client components (FleetMap / LogisticsMap / MapPanel)
packages/core/src   domain layers: fulfillment, sourcing, inventory, analytics, erp + domain/util
                    — everything public is re-exported through src/index.ts (one barrel)
prisma/             schema.prisma, seed.mjs, data/real-fleet.json
scripts/            dev.mjs, set-db-provider.mjs, opensky-probe.mjs, ingest/faa-fleet.mjs, erp-pilot/
```
Only tsconfig in the repo is `apps/web/tsconfig.json` (strict, noEmit, moduleResolution bundler, `@/*` → `./*`). Root `typecheck`/`build` delegate to the web workspace; `packages/core` has no tsc build — type errors surface only via web's typecheck or its test run.

## Commands
`npm run dev` is launched by **`scripts/dev.mjs`**, which injects `--use-system-ca` into NODE_OPTIONS (Node 22.15+) so server-side HTTPS survives the TLS-inspecting proxy on this machine. Running `next dev` directly bypasses this and breaks outbound HTTPS.

```bash
npm install                 # install all workspaces (lockfileVersion 3)
npm run setup               # bootstrap: db:generate + db:push + db:seed
npm run dev                 # dev server (apps/web) on http://localhost:3000, via scripts/dev.mjs
npm run build               # next build, standalone output (delegates to apps/web)
npm run start               # next start (production)
npm run typecheck           # tsc --noEmit in apps/web (strict)

npm run db:generate         # prisma generate
npm run db:push             # prisma db push (sync schema, no migrations)
npm run db:seed             # node prisma/seed.mjs — WIPES all tables, loads demo HEMS scenario
npm run db:reset            # prisma db push --force-reset && db:seed (destructive)
npm run db:provider:sqlite  # flip schema.prisma provider -> sqlite  (set-db-provider.mjs)
npm run db:provider:postgres# flip schema.prisma provider -> postgresql

npm test --workspace @aog/core         # 62 domain unit tests (node --experimental-strip-types --test); no DB/net
npm run demo:phase4 --workspace @aog/core   # printed Phase-4 worked example

npm run pilot:erp           # end-to-end ERP-mirror pilot vs in-process stub; exit 0 PASS / 1 FAIL
npm run pilot:erp:provision # create aog_* Custom Fields + supplier_type Property Setter on a REAL ERPNext

docker compose up --build              # Postgres + one-shot schema push + web on :3000
docker compose --profile seed up seed  # DESTRUCTIVE load of demo scenario into Postgres

node scripts/ingest/faa-fleet.mjs                 # rebuild prisma/data/real-fleet.json from .cache/faa/*
node --use-system-ca scripts/opensky-probe.mjs    # verify OpenSky creds (standalone HTTPS needs the flag)
```

## Data model
Single file `prisma/schema.prisma`, 16 models. Every PK is `id String @id @default(cuid())`; timestamps default `now()`; nullable `DateTime?` marks not-yet-happened states. **No Prisma enums** — status/priority/condition/role/kind/certType/providerKind are `String` with allowed values documented inline and canonically in `apps/web/lib/domain.ts` (SQLite has no enums).

- **Org/auth:** `User` (email, role default `PROCUREMENT`; scrypt `passwordHash`), `Session` (opaque id in httpOnly `aog_session` cookie).
- **Fleet:** `Base` (unique `code` e.g. `KSEA-HEMS1`, lat/lng), `Aircraft` (unique `tailNumber`, → Base).
- **Inventory:** `Part` (+ Phase-4 replenishment fields leadTimeDays/serviceLevel/orderCost/holdingCostPerYear), `StockItem` (quantity, condition `NEW|SV|OH|AR`, cert fields), `Supplier` (kind, reliability, leadTimeHours).
- **AOG procurement chain:** `AogEvent` → `Requisition` → `Rfq` → `Quote` → `PurchaseOrder` → `GoodsReceipt`. (Requisition may be routine: nullable aogEvent, carries base instead.) `GoodsReceipt`/`DispatchJob` are one-to-one with PO via `@unique` poId.
- **Logistics:** `DispatchJob` (providerKind `MANUAL_COURIER|HOT_SHOT|DEDICATED_FLIGHT|AUTONOMOUS_EV|DRONE`, cost/eta, JSON `custodyLog`).
- **Analytics (Phase 4):** `ConsumptionEvent` (demand history, `@@index([partId,baseId,occurredAt])`).
- **ERP mirror:** `ErpSyncRecord` (entityKind, local entityId, externalId, `docHash` change-detector, `@@unique([entityKind, entityId])`).

Named relations disambiguate multiple FKs (User: `declaredBy`/`approvedBy`; Base: `destinationBase`). Projection convention: core `baseId` === `Base.code`, core `partNumber` === `Part.partNumber`; on-hand counts `StockItem.quantity` where condition ∈ {NEW,SV,OH} (AR excluded). The seed prefers real FAA-registry aircraft from `prisma/data/real-fleet.json` (9 genuine tails), silently falling back to 3 fictional tails if that file is missing/unparseable.

## Domain engine (`@aog/core`)
Pure TypeScript, five layers, all re-exported through `src/index.ts`:
- **fulfillment** — `route()`/`selectBest` rank delivery quotes (soonest feasible arrival, cost tiebreak); dispatch lifecycle + chain-of-custody; autonomy (EV/drone) gated on range + payload + per-jurisdiction regulatory approval.
- **sourcing** — `rankQuotes` composite weighted score (speed weighted highest for AOG); simulated marketplace connectors via string-seeded PRNG.
- **inventory** — `planReorders` ((s,S) reorder-point math, Acklam inverse-normal CDF) and `recommendTransfers` (rebalance surplus base → deficit base before buying).
- **analytics** — `summariseSpend`, `summariseSla`, `costPerProvider`.
- **erp** — outbound-only, idempotent sync via content hash (`hashDoc` = key-sorted JSON → FNV-1a-32). `planSync` tiers masters before PO before receipt; `runSync` is sequential, failure-contained, dependency-gated. `reconcile` is **detection-only** (verdicts clean/drifted/missing/error), never mutates.

**ERP "drift-detect-and-reassert"**: core only *detects* drift (`reconcile.ts`) and provides the *re-push* engine (`sync.ts`). The actual repair lives at the web edge — `apps/web/lib/erp.ts` `repairErpMirror()` blanks `docHash` (drifted → next sync PUTs local truth) or `docHash` + `externalId` (missing → next sync POSTs anew), then runs sync. ERP-side edits are detected but **never imported** into operational state.

Tests live in `packages/core/test/*.test.ts` (node:test + node:assert, injected fake fetch/reader). Run `npm test --workspace @aog/core` — 62 pass, no DB/network. Requires Node 22+ (`--experimental-strip-types`). `SAMPLE_NETWORK` (`src/examples/network.ts`) is the single source of truth shared by `demo:phase4` and the web Phase-4 dashboards.

## Integrations
All external integrations are **env-gated** (no vars → zero outbound calls, feature silently absent) and **fail soft** (errors degrade to null/empty, UI shows "unavailable", never 500s). Documented in `.env.example`.
- **NWS weather** (`apps/web/lib/weather.ts`) — keyless (only a self-identifying User-Agent), `api.weather.gov`. Derives flight category VFR/MVFR/IFR/LIFR; fails soft to null per base.
- **OpenSky live fleet** (`apps/web/lib/opensky.ts`) — OAuth2 **client-credentials**; gated on `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`. Aircraft keyed by `icao24` (Mode S hex from real-fleet.json). Token cached ~29 min. Three-way return: **gated/quiet = empty Map, real failure = null** — callers must treat them differently.
- **ERPNext mirror** (`packages/core/src/erp/connectors/erpnext.ts` + `apps/web/lib/erp.ts`) — gated on `ERPNEXT_URL` / `ERPNEXT_API_KEY` / `ERPNEXT_API_SECRET` (all three required); `erpConnectorFromEnv` returns null otherwise. Frappe token auth (`Authorization: token <key>:<secret>`); never throws (every failure is a result row).

Only required env var: `DATABASE_URL` (`file:./dev.db` for SQLite dev). The two map panels share one `/api/map` poller (150s, pauses when tab hidden); `/api/map` is cookie-walled via `requireUser()` in the route handler, but `/api/erp/*` are deliberately auth-free for the headless pilot harness. (Middleware excludes all of `/api/*` from its cookie-presence check; per-route enforcement lives in the handlers.)

## Conventions
- **Doctrine headers:** every module opens with a multi-paragraph block comment explaining WHY (domain reality, tradeoffs), not just what. Match that density in new files.
- **Env-gate + fail-soft idiom:** wrap fetches in try/catch with `AbortSignal.timeout`, return null/empty, never throw. Distinguish gated/empty vs failed/null in return values.
- **Strict TS** (`strict: true`): per-field defensive narrowing (`typeof x === 'number' ? … : null`) on every untrusted external payload; coerce free `String` DB columns against an allowed-value Set with a safe fallback.
- **Core is pure:** no Prisma/IO/clock; functions take plain shapes and accept injectable `now`/`fetchImpl`. All DB↔core translation lives in `apps/web/lib/*`. Core imports use explicit `.ts` extensions and `import type`.
- **Recommend, don't override:** ranking/planning functions surface recommendations; a human/caller commits.
- **Pages:** server components by default; add `'use client'` only for browser APIs (nav-links, Leaflet). Each authenticated page/action starts with `await requireUser()` / `requireRole(...)`; middleware only checks cookie presence (UX, never security — no Prisma on edge). Mutations are server actions via `<form action={...}>` then `revalidatePath()`/`redirect()`. API handlers redirect with a **relative** Location so tunnels/proxies don't bounce users to localhost.
- **Naming:** camelCase fns/vars, PascalCase types/components, UPPER_SNAKE module constants. Domain tokens: core speaks `lower_snake` ("purchase_order"), DB stores `UPPER_SNAKE`; convert via `toDbToken`/`fromDbToken` in `apps/web/lib/domain.ts`. New core modules must be re-exported from `src/index.ts`.

## Gotchas
- **Prisma provider is a schema literal, not env-driven.** Switching SQLite(dev)↔Postgres(prod) requires `scripts/set-db-provider.mjs` (`npm run db:provider:postgres`) **before** `prisma generate`, or you build a client for the wrong DB. The Docker build does this automatically; manual Postgres runs do not. The working tree may be left on either provider depending on the last command — **don't commit `postgresql`** into the schema (sqlite is the committed default).
- **`--use-system-ca` is mandatory for HTTPS on this machine** (TLS-inspecting software's root CA is in the Windows store, not Node's bundle → `UNABLE_TO_VERIFY_LEAF_SIGNATURE`). `npm run dev` injects it; any standalone HTTPS script must run as `node --use-system-ca …` (e.g. opensky-probe).
- **Multiple concurrent CLI windows / Claude sessions edit this same checkout** — edits can race and clobber. Isolate work, prefer narrow edits, re-read a file right before editing if time has passed. **Do not start a second dev server** against this repo (duplicate dev servers cause 500s).
- **Leaflet maps must be client components**, loaded only inside a `next/dynamic` `ssr:false` factory (Leaflet touches `document` at import).
- **Seed is destructive:** `prisma/seed.mjs` wipes every table; against a `postgres://` URL it aborts unless `SEED_CONFIRM=yes` (the compose seed profile sets this), but against SQLite it wipes with no confirmation.
- **`network.ts` silently substitutes `SAMPLE_NETWORK` when stock count is 0** — planning/analytics/overview then show a "sample data" badge; numbers aren't live until the DB has stock.
- **ERP write-safety is load-bearing:** module-scope `inFlightSync`/`inFlightRepair` guards coalesce overlapping runs to avoid duplicate POSTs into the financial system — don't remove them.
- **Known ERP false-drift:** ERPNext recomputes `grand_total` from rate×qty on validate, so a non-divisible PO total can drift a whole cent and reconcile correctly reports drift. String fields compare strictly ('0042' vs '42' is real drift); numeric leniency (half-cent epsilon) applies only to values we pushed.
- **Use the lockfile for real versions** (manifest declares `^15.1.0` etc.). The notional dispatch origin `ORIGIN_HUB` (Spokane parts hub) is centralized in `apps/web/lib/geo.ts` — import it, don't re-declare it (`lat`/`lng` matches core's `GeoPoint`; the fleet map reads `.lng` into its `lon` field).
