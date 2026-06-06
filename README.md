# AOG Procurement & Logistics Platform

A focused procurement + logistics system for a **HEMS** (Helicopter Emergency Medical
Services) operator, built **AOG-first** (Aircraft On Ground): find an airworthy part,
prove it's airworthy, and get it to a (often rural) base fast — then generalize to all
company logistics, with **autonomous EVs/drones as a pluggable fulfillment provider**.

> **Status: Phases 0–1 implemented and runnable** — procurement + AOG core *and* the
> logistics dispatch layer (provider routing, shipment tracking, chain of custody).
> Supplier integrations and autonomous EV/drone providers remain designed but not
> built (the autonomous providers already participate in routing but are gated). See
> [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full design and
> [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build order.

## Quickstart

```bash
cp .env.example .env      # DATABASE_URL=file:./dev.db  (SQLite, no server needed)
npm install
npm run setup             # prisma generate + db push + seed
npm run dev               # http://localhost:3000
```

Click **Declare AOG**, then walk the event: declare → request quotes → select quote →
raise PO → approve → **dispatch (logistics router picks a provider; track shipment +
chain of custody)** → receive (with mandatory airworthiness certificate) → resolve.

Run the domain unit tests (no DB needed):

```bash
npm run test --workspace packages/core
```

## Why this shape (and not an ERP)

ERPs are a solved, commoditized category (NetSuite, SAP, Odoo, ERPNext). We build the
*differentiated slice* — time-critical AOG procurement + a logistics layer where
autonomy is "just another provider" — and assume broad ERP needs are met by adopting an
existing ERP later. The bet that makes the autonomous-EV vision tractable: a grounded
aircraft doesn't care *how* the part arrives, so every delivery method (courier today,
autonomous EV/drone tomorrow) implements one `FulfillmentProvider` interface. See
[§3 of the architecture](docs/ARCHITECTURE.md#3-the-key-insight-autonomy-is-a-fulfillment-provider-not-the-product).

## Repo layout

```
apps/web/          Next.js app (UI + API)            — stub
packages/core/     framework-agnostic domain layer   — types + provider interface stubs
  src/domain/      entities & value types
  src/fulfillment/ FulfillmentProvider interface + provider stubs (the extensibility seam)
prisma/            PostgreSQL schema (SQLite for dev) — the data model
docs/              ARCHITECTURE.md, ROADMAP.md
```

## Tech stack

TypeScript end to end — Next.js (web), a framework-agnostic `packages/core` domain
layer, Prisma + PostgreSQL (SQLite locally). Chosen for one shared language DB→API→UI,
fast iteration, and a testable domain core independent of the web framework.

## Status of each phase

| Phase | What | State |
| --- | --- | --- |
| 0 | Procurement + AOG core | **implemented & runnable** (`apps/web`) |
| 1 | Logistics dispatch layer | **implemented** (`packages/core` + wired into `apps/web`) |
| 2 | Supplier/marketplace integrations | **implemented** (`packages/core` + wired into `apps/web`) |
| 3 | Autonomous EV/drone providers | designed (provider stub present) |
| 4 | Generalize beyond AOG | designed |

## Next step

Phases 0–2 are done. An RFQ now fans out to internal suppliers **and** external AOG
parts networks (`packages/core/src/sourcing`), normalises the results into one quote
shape, and ranks them by price/speed/reliability/condition to surface a recommended
quote. The recommended next build is **Phase 3 — autonomous fulfillment**: back the
`AutonomousEVProvider`/`DroneProvider` stubs with real autonomy APIs and
telemetry-driven custody. See the [roadmap](docs/ROADMAP.md).
