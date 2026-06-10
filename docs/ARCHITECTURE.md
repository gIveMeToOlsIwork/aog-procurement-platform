# AOG Procurement & Logistics Platform — Architecture

> Status: **Phases 0–4 implemented** — procurement + AOG core, the logistics
> dispatch layer, supplier/marketplace sourcing, autonomous EV/drone providers
> (operational behind the same seam, regulatory-gated per jurisdiction), and the
> beyond-AOG layer: predictive stocking, inter-base transfers, spend/SLA/fleet
> analytics, and an outbound ERP system-of-record mirror ([`docs/ERP.md`](ERP.md)).
> This document is the source of truth for *what* we are building and *why*.

## 1. The problem, stated plainly

A **HEMS** operator (Helicopter Emergency Medical Services) makes money — and saves
lives — only when aircraft are flyable. When a helicopter is **AOG** (Aircraft On
Ground) for a missing or failed part, the clock is the whole game: every hour
grounded is missed missions and idle crew. The procurement team's job in that
moment is narrow and brutal:

> *Find the right airworthy part, prove it's airworthy, get it to a (often rural)
> base, and get it installed — as fast as possible.*

This platform is built **for that moment first**, then generalized outward to all
company logistics once the core is proven.

### Why not "just build an ERP"

An ERP (GL/finance, HR, manufacturing, CRM, full inventory, procurement…) is a
solved, commoditized category — NetSuite, SAP, Odoo, **ERPNext** (open source).
Rebuilding one is years of undifferentiated work. We deliberately build the
*sharp, differentiated slice* — time-critical AOG procurement + pluggable
logistics — and assume that broad ERP needs are met by adopting an existing ERP
later and integrating with it.

## 2. Scope & non-goals

**In scope (the slice we differentiate on):**
- Parts master with **airworthiness reality** baked in (condition codes,
  certificates, serial/lot, shelf life).
- Suppliers/vendors (OEM, distributor, broker) and quotes.
- AOG event lifecycle → requisition → quote/PO → receiving → install confirmation.
- A **pluggable logistics/dispatch layer** — couriers today, autonomous EVs/drones
  tomorrow — behind a single interface.

**Explicitly NOT in scope (now):**
- Building autonomous vehicles, autonomy stacks, or drone hardware. We integrate
  with providers; we do not fly or drive anything.
- Full ERP breadth (finance, payroll, manufacturing).
- Maintenance/MRO work-order management (we *trigger from* and *report to* it, but
  the MRO/CAMO system of record stays separate, e.g. via integration).

## 3. The key insight: autonomy is a *fulfillment provider*, not the product

The thing that makes the "autonomous-EV logistics" vision tractable is refusing to
treat autonomy as special. A grounded aircraft does not care *how* the part
arrives — courier van, hot-shot driver, dedicated charter flight, ground
autonomous EV, or drone. Each is a **`FulfillmentProvider`**: something that can
quote, dispatch, track, and confirm delivery of a custody-controlled item.

```
            AOG event needs part P at Base B by time T
                              │
                   ┌──────────┴───────────┐
                   │   Logistics router    │  (picks cheapest/fastest provider
                   │  (FulfillmentProvider │   that meets the SLA + custody rules)
                   │      selection)       │
                   └──────────┬───────────┘
        ┌──────────┬──────────┼──────────┬───────────────┐
   ManualCourier  HotShot  Dedicated   AutonomousEV     Drone
     (today)     (today)    Flight      (future)       (future)
                            (today)
```

Everything below the router implements the same interface (§6). The "steep cost
decline" you're betting on for autonomous EVs becomes a *new class implementing an
existing interface* — not a rewrite. We can ship value with `ManualCourier` on day
one and light up `AutonomousEV` when the economics and regulations arrive.

## 4. Domain model (the data that matters)

Concrete schema lives in [`prisma/schema.prisma`](../prisma/schema.prisma). The
entities and the *reasons they exist*:

| Entity | Why it exists |
| --- | --- |
| **Base** | Operating location; AOG happens *at* a base, often rural → drives last-mile logistics. |
| **Aircraft** | The grounded asset (tail #, type). Ties an AOG event to a fleet position. |
| **Part** | Part master: part number, manufacturer, ATA chapter, serialized vs lot, shelf-life flag. |
| **StockItem** | A physical instance of a part at a location, with **condition code** and **traceability docs**. You cannot "just buy a part" — see §5. |
| **Supplier** | OEM / distributor / broker, with lead time + reliability rating. |
| **AogEvent** | The grounding event: aircraft, base, declared time, MEL reference, priority, status. The heartbeat of the system. |
| **Requisition** | "We need part P (qty N) for event E." Bridges the AOG event to procurement. |
| **Rfq / Quote** | Supplier responses: price, condition, lead time, certs offered. |
| **PurchaseOrder** | Approved commitment to buy, with line items + approval trail. |
| **GoodsReceipt** | Receiving with **certificate capture** (8130-3 / EASA Form 1 / CoC) and condition verification. |
| **DispatchJob** | The logistics leg: origin, destination, chosen provider, ETA, live status, chain of custody. |
| **User / Role** | Procurement, approver, maintenance liaison, admin. Approvals are role-gated. |

## 5. Aviation reality this design refuses to ignore

A generic procurement tool would get an aviation operator in trouble. Non-negotiables
baked into the model:

- **Airworthiness & traceability.** A part needs a paper trail: **FAA 8130-3**,
  **EASA Form 1**, or OEM **Certificate of Conformance**. `StockItem` and
  `GoodsReceipt` carry cert references — an uncertified part is not installable, full
  stop.
- **Condition codes.** NEW / SV (serviceable) / OH (overhauled) / AR (as removed).
  A quote for an "AR" part is not the same offer as "NEW". Quotes carry condition.
- **Serial / lot tracking + shelf life.** Life-limited and serialized parts must be
  traceable to a specific instance; consumables (seals, fluids) have expiry.
- **MEL linkage.** The Minimum Equipment List determines whether a defect is truly
  grounding. `AogEvent` references the MEL item driving the AOG.
- **Chain of custody.** For any dispatch — especially autonomous/unattended — we must
  prove who/what held the part end to end. This is a *first-class* field on
  `DispatchJob`, not an afterthought, precisely because autonomous delivery removes
  the human courier who today implicitly vouches for custody.

## 6. The fulfillment interface (the extensibility seam)

Defined in [`packages/core/src/fulfillment/provider.ts`](../packages/core/src/fulfillment/provider.ts):

```ts
interface FulfillmentProvider {
  readonly id: string;
  readonly kind: "manual_courier" | "hot_shot" | "dedicated_flight"
               | "autonomous_ev" | "drone";

  quote(request: DispatchRequest): Promise<DispatchQuote>;     // can you do it, how fast, how much
  dispatch(job: DispatchOrder): Promise<DispatchHandle>;       // commit + start moving
  track(handle: DispatchHandle): Promise<DispatchStatus>;      // where is it, custody intact?
  cancel(handle: DispatchHandle): Promise<void>;
}
```

- `ManualCourierProvider` (today) — a human books a courier; status updates entered/
  polled. Ships value immediately.
- `AutonomousEVProvider` / `DroneProvider` (future) — same methods, backed by a
  vendor's autonomy API. Custody/telemetry come from the vehicle instead of a person.

The **logistics router** asks every eligible provider for a `quote`, filters by SLA
and custody constraints, and picks the best — the same code path regardless of which
providers exist.

### Honest caveats on the autonomous future
These are *why it's a future provider, not the MVP* — and they're product risks, not
just code:
- **Regulatory:** road autonomy approvals vary by jurisdiction; drone **BVLOS**
  (beyond visual line of sight) is heavily restricted. Rural HEMS bases are both the
  best use case and the hardest airspace/road environment.
- **Payload & range:** many AOG parts are small/light (good for drones) but some are
  large (engines, gearboxes) — autonomy covers a *subset* of jobs, so multi-provider
  routing is permanent, not transitional.
- **Custody of certified parts:** an unattended vehicle must not break the
  airworthiness paper/seal chain — hence custody as a first-class field.

## 7. Technical architecture

```
apps/
  web/            Next.js (App Router) — UI + API routes/server actions
packages/
  core/           framework-agnostic domain: types, AOG/procurement logic,
                  FulfillmentProvider interface + provider implementations
prisma/
  schema.prisma   PostgreSQL schema (SQLite for local dev)
docs/             this design + roadmap
```

- **Language:** TypeScript end to end — one language, shared types from DB → API → UI.
- **Domain lives in `packages/core`**, deliberately *not* in the web app, so logic is
  unit-testable and the provider interface is reusable by future surfaces (a
  dispatcher console, a mobile app, a CLI for ops).
- **DB:** PostgreSQL via Prisma; SQLite for zero-setup local dev.
- **Validation:** Zod schemas shared between API boundary and core.
- **Auth/roles:** role-gated approvals (procurement vs approver vs admin) — stubbed
  for now.

## 8. Build order (see [ROADMAP.md](./ROADMAP.md))

1. **Procurement + AOG core** — entities, requisition → PO → receiving, AOG lifecycle.
2. **Logistics dispatch** — `FulfillmentProvider` interface + `ManualCourier`, tracking.
3. **Supplier integrations** — RFQ automation, AOG parts networks/marketplaces.
4. **Autonomous providers** — EV/drone behind the same interface + routing optimization.
5. **Generalize beyond AOG** — routine procurement, all-company logistics, analytics,
   predictive stocking.
```
