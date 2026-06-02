# AOG Procurement & Logistics Platform

A focused procurement + logistics system for a **HEMS** (Helicopter Emergency Medical
Services) operator, built **AOG-first** (Aircraft On Ground): find an airworthy part,
prove it's airworthy, and get it to a (often rural) base fast — then generalize to all
company logistics, with **autonomous EVs/drones as a pluggable fulfillment provider**.

> **Status: design + scaffold only.** No features are implemented yet. This repo
> currently contains the architecture, a data model, and typed stubs that mirror it.
> See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full design and
> [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build order.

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
| 0 | Procurement + AOG core | designed, not implemented |
| 1 | Logistics dispatch layer | interface stubbed |
| 2 | Supplier/marketplace integrations | designed |
| 3 | Autonomous EV/drone providers | designed (provider stub present) |
| 4 | Generalize beyond AOG | designed |

## Next step

Pick a phase from the [roadmap](docs/ROADMAP.md) to implement. Phase 0 (procurement +
AOG core) is the recommended starting point.
