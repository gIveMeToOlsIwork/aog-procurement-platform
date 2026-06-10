# Phase 4 — Generalizing beyond AOG

> Status: **core logic implemented and unit-tested** (`packages/core/src/inventory`,
> `packages/core/src/analytics`), with two ways to see it run: a runnable CLI
> worked example ([`packages/core/demo/phase4.ts`](../packages/core/demo/phase4.ts))
> and interactive web dashboards (`apps/web` → **/planning**, **/analytics**).
> Both render the *same* reference scenario
> ([`packages/core/src/examples/network.ts`](../packages/core/src/examples/network.ts))
> through the *same* `@aog/core` functions. The dashboards now feed from live
> Prisma-backed stock / demand-history / delivered-leg data when present
> (`apps/web/lib/network.ts`), falling back to the reference scenario on an
> empty database — the functions didn't change. The phase's final bullet, the
> outbound ERP system-of-record mirror, is described in [`docs/ERP.md`](ERP.md).

Phases 0–3 make the platform good at a *reaction*: an aircraft is grounded, find
the airworthy part, prove it, move it, install it. That is the sharp, life-saving
core. But the most valuable AOG is the one that never happens — and the cheapest
delivery is the one you never dispatch. Phase 4 turns the same machinery toward
**prevention and steady-state operation**, the "for all company logistics" half of
the thesis, without adding a second system.

It rests on three moves, each a small, pure addition to `packages/core` behind the
same "recommend, don't override" discipline the quote ranker and dispatch router
already use.

To see them run end to end:

```
# the narrated CLI worked example (no install, no DB, no network):
cd packages/core && npm run demo:phase4

# the interactive dashboards (from the repo root):
npm install && npm run dev      # → http://localhost:3000/planning  and  /analytics
```

The CLI builds one realistic three-base HEMS network and calls the exact
functions the tests and the dashboards call. The output below is that script's,
verbatim; the dashboards render the same numbers as clickable tables and bars.

---

## 1. Predictive stocking — price the stockout *before* it grounds an aircraft

A stockout of a grounding part **is** a future AOG. So the question "how much of
this part should sit at this base?" is really "how much are we willing to pay to
avoid a grounding while a replacement is in transit?" That is the classic
reorder-point model, stated in aviation terms:

```
reorderPoint (s) = mean demand over lead time  +  safety stock
safetyStock      = z(serviceLevel) · σ_daily · √leadTimeDays
orderUpTo  (S)   = reorderPoint + batch        (EOQ when costs are known)
```

Two ideas do the work. **Lead-time demand** is what you expect to consume while a
new order ships. **Safety stock** is the buffer above that for the days demand
runs hot — sized by the service level you choose (a grounding rotor part runs a
hotter level than a filter) via the standard-normal quantile `z`. We compute `z`
from the service level with an Acklam inverse-normal approximation
([`util/stats.ts`](../packages/core/src/util/stats.ts)) rather than ship a stats
dependency.

When inventory position (on-hand + on-order) falls to or below `s`, the planner
surfaces a routine requisition to lift it back to `S`. It never buys on its own.

```
── Reorder picture (most urgent first) ───────────────────────────────────────
part      base      on-hand   ROP  up-to  order  status
206-040   PNW-2           5    13     22     17  ▲ BELOW reorder point
206-040   PNW-3          11     9     15      —  ok
FLT-118   PNW-2           8     5     30      —  ok
206-040   PNW-1          30    12     20      —  ok
FLT-118   PNW-1          60    12     55      —  ok

── Why ROP = 13 for 206-040 @ PNW-2 ──────────────────────────────────────────
  lead-time demand = 1.4/day × 6 d            = 8.4
  safety stock     = z(0.98) × σ 0.9 × √6 d  = 2.05 × 0.9 × 2.45 → 5
  reorder point    = ceil(8.4 + 5)              = 13
  on hand 5 ≤ 13: a stockout here is a *future* AOG, so act now.
```

The reorder point is never a black box: the same numbers that set it are the ones
shown to the planner. Note that a higher service level (0.98 for the rotor link)
buys more safety stock for the same volatility — the dial an operator actually
turns is "how grounding-tolerant is this part?", not a raw quantity.

Implementation: [`inventory/reorder.ts`](../packages/core/src/inventory/reorder.ts).

## 2. Inter-base transfers — rebalance before you buy

PNW-2 is 17 units short of its replenish-up-to level. The reflex is a purchase
order. But the network already *owns* this part: the Spokane hub deliberately
holds a central buffer for its rural spokes, and is sitting above its own
replenish-up-to level. Moving idle stock to where it's needed is cheaper than
buying new, keeps capital from being tied up in duplicate inventory, and — for an
already-certified part — is simply a dispatch leg the Phase 1–3 router knows how
to run.

```
── Cheapest fix is not always a purchase ─────────────────────────────────────
  206-040: move 10× from PNW-1 (Spokane hub) → PNW-2, 106.8 km
     residual 7× → routine PO (no aircraft is down: ROUTINE, not AOG)
  A transfer is just a dispatch leg the Phase 1–3 router already runs.
```

The rule is conservative on purpose: a base may only give up stock **above its
own** order-up-to level (so rebalancing never robs one base into the buffer it was
holding for itself), and deficits pull from the **nearest** surplus base first
(shortest, cheapest leg). Here the hub covers 10 of the 17; only the residual 7 is
bought — and it's bought as a *routine* line, because no aircraft is down yet. That
last point is the whole Phase-4 shift: spend that used to arrive as an AOG
emergency now arrives as planned restock.

Implementation: [`inventory/transfer.ts`](../packages/core/src/inventory/transfer.ts).

## 3. Analytics — where the money and the time actually go

Once logistics is company-wide, the questions become managerial: are we hitting
SLAs, where does spend concentrate, and which provider is genuinely cheapest per
leg? Three rollups over flat fact records (projectable from POs, AOG events and
dispatch jobs without dragging the database into the domain layer).

### Spend — and the AOG premium it exists to shrink

```
── Spend, last quarter — $53,350 across 6 lines ──────────────────────────────
  AOG       ██████████████··········  58%  $31,150
  CRITICAL  ███·····················  11%  $6,100
  ROUTINE   ███████·················  30%  $16,100
  AOG-premium share = 58% — the exact slice predictive stocking exists to shrink.
```

The **AOG-premium share** is the headline. 58% of spend arriving as AOG emergencies
is exactly the cost that §1 and §2 attack: every grounding converted to planned
restock moves money leftward out of that bar. It is the one number that tells you
whether predictive stocking is working over time.

### SLA and the autonomy-crossover scoreboard

```
── SLA — 88% on-time, 4.75 h mean resolution ─────────────────────────────────
  8/8 legs delivered · 1 SLA breach(es)

── Cost per delivered leg, cheapest first (the autonomy-crossover scoreboard)
  provider           legs   avg/leg  on-time
  drone                 3    $64.33      67%
  autonomous_ev         2       $74     100%
  manual_courier        1      $120     100%
  hot_shot              1      $240     100%
  dedicated_flight      1    $1,850     100%
```

This table is the quantified version of the platform's founding bet (see
[ARCHITECTURE §3](./ARCHITECTURE.md)): autonomy is *just another provider*, and the
moment its cost-per-leg drops below the human-driven modes, you have hard evidence
to shift volume onto it. Here it already has — but the drone's 67% on-time rate is
an honest caveat: it's cheapest, yet it slipped one tight AOG SLA, so the router is
right to keep faster (pricier) modes available for the hardest deadlines. Cheapest
is a *default*, not a mandate; the dispatch router still picks per request.

Implementations: [`analytics/spend.ts`](../packages/core/src/analytics/spend.ts),
[`analytics/performance.ts`](../packages/core/src/analytics/performance.ts).

---

## Why it's the same system, not a second one

Nothing in Phase 4 forks the architecture. Reorder and transfer suggestions are
just inputs that produce **routine** requisitions and dispatch legs — flowing
through the very PO and `FulfillmentProvider` machinery built in Phases 0–3. The
analytics are read-only projections of records those phases already create. The
"generalize beyond AOG" step is therefore additive: the sharp AOG core stays
sharp, and the same primitives, pointed at steady state, prevent the next
grounding and run the routine network. That is the bet the roadmap opened with —
ship value for the AOG moment first, then generalize outward — closed.

See also: [ROADMAP.md](./ROADMAP.md) · [ARCHITECTURE.md](./ARCHITECTURE.md).
