# Roadmap

From "useful for AOG today" → "all-company autonomous logistics later". Each phase
ships standalone value; nothing here requires the next phase to be worth running.

## Phase 0 — Procurement + AOG core  ✅ **done** (`apps/web`)
**Goal:** a procurement team can run an AOG event end to end (no fancy logistics yet).
- Parts master, suppliers, bases, aircraft.
- AOG event lifecycle: declare → requisition → quote → PO → receiving → install confirm.
- Airworthiness fields: condition codes, certificate capture, serial/lot.
- Role-gated approvals.
- **Done when:** create an AOG event and walk it to "part received & certified" with a
  full audit trail.

## Phase 1 — Logistics dispatch layer  ✅ **done** (`packages/core` + `apps/web`)
**Goal:** the part actually *moves*, tracked, with custody.
- `FulfillmentProvider` interface, implemented in `packages/core`.
- `ManualCourierProvider` + `HotShotProvider` + `DedicatedFlightProvider` (operational);
  `AutonomousEVProvider` + `DroneProvider` participate in routing but are Phase-3-gated.
- `DispatchJob` lifecycle, live status, chain-of-custody record.
- Logistics router: quote all eligible providers, pick soonest feasible ETA.
- Provider-agnostic dispatch/custody state machine, unit-tested.
- **Done when:** an AOG requisition produces a tracked dispatch to a base. ✓

## Phase 2 — Supplier & marketplace integrations  ✅ **done** (`packages/core` + `apps/web`)
**Goal:** stop typing; let the network find parts.
- `SupplierConnector` interface + `gatherQuotes` fan-out, mirroring the Phase-1
  fulfillment router. Lives in `packages/core/src/sourcing`.
- RFQ broadcast now collects internal supplier quotes **and** external network
  quotes (`IlsNetworkConnector`, `PartsBaseConnector`), normalised into one Quote
  shape; network sellers are upserted as suppliers so a chosen quote flows into a
  PO like any other.
- `rankQuotes` scores price / speed / reliability / condition (set-normalised) and
  surfaces a *recommended* quote without removing the buyer's choice — the same
  pattern the dispatch router uses for providers. Unit-tested.
- **Done when:** an RFQ returns ranked quotes from internal + marketplace sources
  with a recommendation shown in the UI. ✓

## Phase 3 — Autonomous fulfillment  ✅ **done** (`packages/core`)
**Goal:** the original vision — autonomous EVs/drones as just-another-provider.
- `AutonomousEVProvider` + `DroneProvider` operational behind the same
  `FulfillmentProvider` seam, on a vendor-API-shaped adapter layer
  (`fulfillment/providers/_autonomy.ts`); the router treats both as
  just-another-provider across mixed fleets and payload/range limits.
- Telemetry-driven tracking + custody: with no human courier to vouch, custody
  events are emitted by the *vehicle* and `track()` derives position + custody
  from telemetry.
- Regulatory gating per jurisdiction (road autonomy, drone BVLOS) via
  `fulfillment/regulatory.ts` — quotes now pass against range, payload, *and*
  law; constructor-injected approved regions keep providers visible but inert
  until a jurisdiction is cleared. Unit-tested.
- **Done when:** an autonomous provider wins a routed dispatch and completes it
  with telemetry custody, while ungated jurisdictions exclude it. ✓

## Phase 4 — Generalize beyond AOG  ✅ **done** (`packages/core` + `apps/web`)
**Goal:** "for all company logistics", as the EV economics improve.
- ✅ Predictive stocking / reorder points to *prevent* AOGs — `inventory/reorder.ts`:
  reorder point = lead-time demand + safety stock (`z(serviceLevel)·σ·√leadTime`),
  EOQ batch sizing, "recommend a routine requisition, don't auto-buy".
- ✅ Inter-base transfers — `inventory/transfer.ts`: rebalance a part from the
  nearest base with movable surplus into a base below its reorder point before
  buying new (a transfer is just a dispatch leg the Phase 1–3 router runs).
- ✅ Spend analytics, SLA, cost-per-delivery by provider — `analytics/`:
  spend by supplier/base/category/priority (incl. the AOG-premium share), on-time
  rate + AOG-resolution time, and per-provider cost-per-leg (the autonomy
  crossover scoreboard). All unit-tested.
- ✅ `apps/web` planning + analytics dashboards (`/planning`, `/analytics`) are
  fed from live Prisma stock / demand-history / delivered-leg tables
  (`apps/web/lib/network.ts`), falling back to the shared reference scenario
  (`packages/core/src/examples`) when the DB is empty; a runnable CLI worked
  example (`npm run demo:phase4`) and `docs/PHASE4.md` make the reasoning
  legible without standing up the app.
- ✅ Integration with an adopted ERP (ERPNext) as financial system of record —
  push-only, idempotent, dependency-ordered mirror behind an `ErpConnector`
  seam (`packages/core/src/erp`), gated off until configured, with an `/erp`
  sync dashboard. See [`docs/ERP.md`](./ERP.md).
- **Core done when:** reorder/transfer suggestions and spend/SLA/fleet rollups
  compute from flat records, fully unit-tested. ✓

---

### Risks tracked from day one
- **Regulatory** (autonomy/BVLOS) gates Phase 3, not earlier phases — by design.
- **Airworthiness/custody** must hold across *every* provider, including unattended ones.
- **Payload/range** means multi-provider routing is permanent — autonomy is additive.
