# AOG Procurement & Logistics Platform

A focused procurement + logistics system for a **HEMS** (Helicopter Emergency Medical
Services) operator, built **AOG-first** (Aircraft On Ground): find an airworthy part,
prove it's airworthy, and get it to a (often rural) base fast — then generalize to all
company logistics, with **autonomous EVs/drones as a pluggable fulfillment provider**.

> **Status: Phases 0–4 implemented and runnable** — procurement + AOG core, the
> logistics dispatch layer (provider routing, shipment tracking, chain of custody),
> supplier/marketplace sourcing with quote ranking, autonomous EV/drone providers
> with regulatory gating, and the generalize-beyond-AOG layer (predictive stocking,
> inter-base transfers, analytics — dashboards fed from live Prisma data) plus an
> outbound mirror to an adopted ERP ([ERPNext](docs/ERP.md)). See
> [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full design and
> [`docs/ROADMAP.md`](docs/ROADMAP.md) for the build order.

## Quickstart

```bash
cp .env.example .env      # DATABASE_URL=file:./dev.db  (SQLite, no server needed)
npm install
npm run setup             # prisma generate + db push + seed
npm run dev               # http://localhost:3000
```

Log in as `approver@hems.example` / `aog-demo` — all seeded users share that
password (the login page lists them; the approver role can also approve POs).

The home page is an **operations overview** — a KPI grid (active AOG, reorder
alerts, transfers, on-time rate, spend, ERP sync posture) deep-linking into each
surface. Click **Declare AOG**, then walk the event: declare → request quotes →
select quote → raise PO → approve → **dispatch (logistics router picks a provider;
track shipment + chain of custody)** → receive (with mandatory airworthiness
certificate) → resolve. Then visit **/aog** (the event list), **/planning**
(reorder points + transfers), **/analytics** (spend, SLA, cost-per-leg by
provider), and **/erp** (sync state of the outbound ERPNext mirror — inert until
configured, see [`docs/ERP.md`](docs/ERP.md)). To watch the ERP mirror work end
to end without an ERPNext deployment, run `npm run pilot:erp` — an isolated
rehearsal against a Frappe-API-shaped stub, reconciliation and repair of
ERP-side edits included.

Run the domain unit tests (no DB needed):

```bash
npm run test --workspace packages/core
```

## Why this shape (and not an ERP)

ERPs are a solved, commoditized category (NetSuite, SAP, Odoo, ERPNext). We build the
*differentiated slice* — time-critical AOG procurement + a logistics layer where
autonomy is "just another provider" — and meet broad ERP needs by adopting one:
this platform stays the *operational* system, and an adopted ERPNext is the financial
system of record, mirrored outbound (see [`docs/ERP.md`](docs/ERP.md)). The bet that
makes the autonomous-EV vision tractable: a grounded aircraft doesn't care *how* the
part arrives, so every delivery method (courier today,
autonomous EV/drone tomorrow) implements one `FulfillmentProvider` interface. See
[§3 of the architecture](docs/ARCHITECTURE.md#3-the-key-insight-autonomy-is-a-fulfillment-provider-not-the-product).

## Repo layout

```
apps/web/          Next.js app (UI + API + dashboards: /planning, /analytics, /erp)
packages/core/     framework-agnostic domain layer (unit-tested, no DB)
  src/domain/      entities & value types
  src/fulfillment/ FulfillmentProvider seam: providers, router, custody, regulatory gating
  src/sourcing/    SupplierConnector seam: marketplace connectors + quote ranking
  src/inventory/   reorder points + inter-base transfers (Phase 4)
  src/analytics/   spend, SLA, cost-per-delivery rollups (Phase 4)
  src/erp/         ErpConnector seam: outbound ERPNext mirror (Phase 4)
prisma/            PostgreSQL schema (SQLite for dev) — the data model
docs/              ARCHITECTURE.md, ROADMAP.md, PHASE4.md, ERP.md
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
| 3 | Autonomous EV/drone providers | **implemented** (regulatory-gated, telemetry custody) |
| 4 | Generalize beyond AOG | **implemented** (live dashboards + [ERP mirror](docs/ERP.md)) |

## Next horizon

All five roadmap phases are built. What's deliberately *not* done yet — the honest
list, drawn from the risks the roadmap has tracked from day one:

- **Pilot against a live ERPNext instance.** The pipeline is rehearsed end to
  end against a Frappe-shaped stub (`npm run pilot:erp`) and a provisioning
  script readies a stock instance (`npm run pilot:erp:provision`); what remains
  is running both against a live deployment ([details](docs/ERP.md)).
- **Inbound ERP reconciliation — now built.** The mirror detects ERP-side
  edits and deletes (**/erp/reconcile**), and repair re-asserts local truth by
  re-pushing our values. Backflow into operations (payment status, ERP-side
  edits as inputs) remains deliberately out of scope.
- **Real vendor autonomy APIs.** The EV/drone providers run on vendor-API-shaped
  simulations; swapping in a real vendor is a provider-class change, not a rewrite.
- **PostgreSQL deployment hardening** (today's zero-setup default is SQLite).
  **Auth is now real** — scrypt-hashed passwords, DB-backed sessions in an
  httpOnly cookie, and role-gated server actions (`apps/web/lib/auth.ts`); what
  remains on this front is the Postgres move itself.

See the [roadmap](docs/ROADMAP.md) for what each phase shipped.
