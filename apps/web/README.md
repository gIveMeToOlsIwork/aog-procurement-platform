# apps/web

Next.js (App Router) web app for the AOG Procurement & Logistics platform.

**Status: Phases 0–1 implemented and runnable.** Walks an AOG event end to end:
declare → requisition → request quotes → select quote → raise PO → approve →
dispatch (logistics router picks a provider; shipment tracked with chain of custody) →
receive (with mandatory airworthiness certificate capture) → resolve. The dispatch
layer comes from `@aog/core` (providers, router, custody state machine).

## Run it

From the **repo root** (one-time setup creates + seeds a local SQLite DB):

```bash
cp .env.example .env      # DATABASE_URL=file:./dev.db
npm install
npm run setup             # prisma generate + db push + seed
npm run dev               # http://localhost:3000
```

Then: **Declare AOG** on the dashboard and click through the lifecycle. Seed data
includes 2 bases, 2 aircraft, 3 parts, and 3 suppliers (OEM / distributor / broker)
so quote selection is meaningful.

## Layout

```
app/
  layout.tsx          shell + nav
  page.tsx            dashboard (active + resolved AOG events)
  aog/new/page.tsx    declare an AOG event
  aog/[id]/page.tsx   event detail — stepper + the next valid action at each stage
  actions.ts          server actions implementing the lifecycle transitions
lib/
  db.ts               Prisma client singleton
  domain.ts           allowed status/code values (canonical for the app)
```

Business logic lives in `actions.ts` (server) over Prisma. The data model is
[`../../prisma/schema.prisma`](../../prisma/schema.prisma). For the design rationale
see [the architecture doc](../../docs/ARCHITECTURE.md).

> SQLite can't store Prisma enums, so status/code fields are `String` with allowed
> values in `lib/domain.ts`. Switch the datasource to `postgresql` for production.
