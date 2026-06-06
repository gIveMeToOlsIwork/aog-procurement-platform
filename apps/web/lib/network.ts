/**
 * Live data projection layer (Phase 4).
 *
 * The Phase-4 dashboards (`apps/web/app/planning`, `.../analytics`) and the
 * runnable demo narrate one scenario from one set of record shapes. Until now
 * the web app drove those dashboards from the hand-built `SAMPLE_NETWORK` in
 * `@aog/core` so the surface renders without a database. This module is the
 * *production* equivalent: it queries Prisma and projects live stock, demand
 * history and delivered legs into the exact shapes `@aog/core`'s Phase-4
 * functions consume (`planReorders`, `recommendTransfers`, `summariseSpend`,
 * `summariseSla`, `costPerProvider`).
 *
 * Design notes — keeping core clean of Prisma:
 *  - `@aog/core` is framework-agnostic and never imports Prisma. All the
 *    DB→core translation (token casing, code→GeoPoint, the demand statistics)
 *    lives here, at the edge, exactly where docs/ARCHITECTURE.md §4 puts it.
 *  - The seed author and the dashboards follow the same conventions encoded
 *    below: core `baseId` === `Base.code`, core `partNumber` === `Part.partNumber`.
 *  - Where the data model can't supply a value (an optional cost, a missing
 *    lead time) we fall back to a conservative default and document *why*
 *    inline, so a stockout is never silently caused by a null.
 */

import type {
  GeoPoint,
  ProviderKind,
  Priority,
  StockPosition,
  DemandProfile,
  ReplenishmentParams,
  SpendRecord,
  DeliveryRecord,
} from "@aog/core";
import { SAMPLE_NETWORK, SAMPLE_BASES, SAMPLE_PARTS } from "@aog/core";

import { prisma } from "@/lib/db";
import { fromDbToken } from "@/lib/domain";

/**
 * Everything the Phase-4 functions need to tell one coherent story, projected
 * out of the live database (or the reference scenario as a fallback). Mirrors
 * the shape of `SAMPLE_NETWORK` so the dashboards can swap between them freely.
 */
export interface NetworkData {
  /** Display metadata per base, keyed by core baseId (=== Base.code). */
  bases: Record<string, { name: string; rural: boolean; at: GeoPoint }>;
  /** partNumber -> human description. */
  parts: Record<string, string>;
  /** baseId -> coordinates; the transfer planner routes/ranks over this. */
  baseLocations: Map<string, GeoPoint>;
  positions: StockPosition[];
  demand: DemandProfile[];
  params: ReplenishmentParams[];
  spend: SpendRecord[];
  deliveries: DeliveryRecord[];
  /** "live" when projected from the DB, "sample" when the DB had no stock. */
  source: "live" | "sample";
}

// --- Conventions / gap-filling constants ------------------------------------

/**
 * Stock conditions that count toward serviceable on-hand. "AR" (as-removed) is a
 * core that has come off an aircraft and is not yet airworthy, so it is excluded
 * from cover — it can't fill demand until overhauled.
 */
const SERVICEABLE_CONDITIONS = new Set(["NEW", "SV", "OH"]);

/**
 * DispatchJob statuses that mean the inbound units have *settled* (arrived or
 * died) and therefore no longer count as on-order cover.
 */
const SETTLED_DISPATCH_STATUSES = new Set(["DELIVERED", "FAILED", "CANCELLED"]);

/** PO statuses that represent committed (settled) spend worth analysing. */
const SETTLED_PO_STATUSES = new Set(["ORDERED", "RECEIVED"]);

/**
 * Trailing demand window. We characterise per-day demand over the last 90 days
 * so reorder points reflect recent reality (seasonal/fleet changes) rather than
 * all-time history. `windowEnd` is captured once so every per-base computation
 * shares an identical window.
 */
const DEMAND_WINDOW_DAYS = 90;

/** Conservative replenishment defaults when a Part hasn't been tuned yet. */
const DEFAULT_LEAD_TIME_DAYS = 7; // a sane one-week supplier lead time
const DEFAULT_SERVICE_LEVEL = 0.95; // mid-range cover (rotor links run hotter)

/** Valid core ProviderKind tokens — a DispatchJob that doesn't map is skipped. */
const PROVIDER_KINDS = new Set<ProviderKind>([
  "manual_courier",
  "hot_shot",
  "dedicated_flight",
  "autonomous_ev",
  "drone",
]);

/**
 * Priority lives in the DB as a free `String`, so coerce defensively: an
 * out-of-vocabulary value would otherwise flow straight into an undefined
 * analytics bucket. Unknown / null → ROUTINE (the safe, non-premium default).
 */
const PRIORITIES = new Set<Priority>(["AOG", "CRITICAL", "ROUTINE"]);
const toPriority = (value: string | null | undefined): Priority =>
  value && PRIORITIES.has(value as Priority) ? (value as Priority) : "ROUTINE";

/** Round to 3 decimals, keeping a number (never floor to int — fractions of a
 *  part/day are meaningful for safety-stock math). */
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Whole days between two instants (UTC-midnight bucketing for the demand grid). */
const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Project the live database into the Phase-4 record shapes. Issues a handful of
 * batched queries with `include`/`select` (no per-row N+1), then reshapes in
 * memory. Falls back to the reference scenario when the DB holds no stock at all
 * so the dashboards never render empty.
 */
export async function loadNetwork(): Promise<NetworkData> {
  // Anchor the demand window to UTC midnight so the per-day grid spans EXACTLY
  // DEMAND_WINDOW_DAYS calendar buckets (today + the prior N-1 days). Using a
  // raw `now - N*day` span would touch N+1 distinct UTC dates, so `days.size`
  // could reach N+1 and make `zeroDays` negative — quietly understating variance
  // (and thus safety stock). `dayKey` buckets by UTC date, so we align to it.
  const windowEnd = new Date();
  const endMidnightMs = Date.UTC(
    windowEnd.getUTCFullYear(),
    windowEnd.getUTCMonth(),
    windowEnd.getUTCDate(),
  );
  const windowStart = new Date(endMidnightMs - (DEMAND_WINDOW_DAYS - 1) * 86_400_000);

  // --- Batched reads ------------------------------------------------------
  // Five queries cover the whole projection. Relations are pulled via
  // `include`/`select` so we never round-trip per row.
  const [bases, stockItems, inbound, consumption, settledPOs, dispatchJobs] = await Promise.all([
    prisma.base.findMany({
      select: { code: true, name: true, lat: true, lng: true, isRural: true },
    }),
    // Serviceable on-hand: filtered to countable conditions in SQL.
    prisma.stockItem.findMany({
      where: { condition: { in: [...SERVICEABLE_CONDITIONS] } },
      select: {
        quantity: true,
        part: { select: { partNumber: true } },
        base: { select: { code: true } },
      },
    }),
    // On-order: inbound dispatch jobs not yet settled, with the ordered qty
    // (from PO -> Requisition.quantity) and the destination base.
    prisma.dispatchJob.findMany({
      where: { status: { notIn: [...SETTLED_DISPATCH_STATUSES] } },
      select: {
        destinationBase: { select: { code: true } },
        po: {
          select: {
            requisition: {
              select: { quantity: true, part: { select: { partNumber: true } } },
            },
          },
        },
      },
    }),
    // Demand history within the trailing window.
    prisma.consumptionEvent.findMany({
      where: { occurredAt: { gte: windowStart, lte: windowEnd } },
      select: {
        quantity: true,
        occurredAt: true,
        part: { select: { partNumber: true } },
        base: { select: { code: true } },
      },
    }),
    // Settled spend lines, with supplier, category (ATA chapter) and the base
    // attribution path (AOG event base, else routine requisition base).
    prisma.purchaseOrder.findMany({
      where: { status: { in: [...SETTLED_PO_STATUSES] } },
      select: {
        totalPrice: true,
        supplier: { select: { name: true } },
        requisition: {
          select: {
            part: { select: { ataChapter: true } },
            base: { select: { code: true } },
            aogEvent: {
              select: { priority: true, base: { select: { code: true } } },
            },
          },
        },
      },
    }),
    // Dispatch legs for SLA / cost-per-provider analytics. FAILED/CANCELLED legs
    // are excluded: they never delivered, so counting them would inflate the leg
    // total and charge their cost against the provider on a "cost per delivered
    // leg" board. In-flight legs (not yet settled) are kept — they count toward
    // the total but, lacking a deliveredAt, are correctly excluded from on-time.
    prisma.dispatchJob.findMany({
      where: { status: { notIn: ["FAILED", "CANCELLED"] } },
      select: {
        providerKind: true,
        status: true,
        etaAt: true,
        cost: true,
        promisedBy: true,
        deliveredAt: true,
        createdAt: true,
        destinationBase: { select: { code: true } },
        po: {
          select: {
            requisition: {
              select: {
                aogEvent: { select: { priority: true, declaredAt: true } },
              },
            },
          },
        },
      },
    }),
    // The Part catalogue (descriptions + replenishment policy) is read inside
    // the params step below to keep its dependency on `positions` explicit.
  ]);

  // --- Fallback: empty DB -> reference scenario ---------------------------
  // "Zero stock rows" is our signal that the DB hasn't been seeded yet (a fresh
  // checkout, or this agent running before the seed lands). Returning the
  // sample keeps every dashboard populated and self-explanatory.
  if (stockItems.length === 0) {
    return fromSampleNetwork();
  }

  // --- bases / baseLocations ----------------------------------------------
  // Map code -> display metadata. Bases lacking coordinates are still listed in
  // `bases` (so stock at them is visible) but kept OUT of `baseLocations`: the
  // transfer planner can't route to/from an unlocated base.
  const basesOut: NetworkData["bases"] = {};
  const baseLocations = new Map<string, GeoPoint>();
  for (const b of bases) {
    if (b.lat != null && b.lng != null) {
      const at: GeoPoint = { lat: b.lat, lng: b.lng };
      basesOut[b.code] = { name: b.name, rural: b.isRural, at };
      baseLocations.set(b.code, at);
    } else {
      // No coords: show it, but with a zeroed point so the type holds. It is
      // deliberately absent from baseLocations so transfers skip it.
      basesOut[b.code] = { name: b.name, rural: b.isRural, at: { lat: 0, lng: 0 } };
    }
  }

  // --- positions ----------------------------------------------------------
  // onHand = Σ serviceable StockItem.quantity per (part, base).
  // onOrder = Σ inbound-not-settled DispatchJob -> PO -> Requisition.quantity
  //           per (requisition.part, destinationBase).
  const positionKey = (partNumber: string, baseId: string) => `${partNumber}@${baseId}`;
  const onHandByKey = new Map<string, number>();
  for (const item of stockItems) {
    const key = positionKey(item.part.partNumber, item.base.code);
    onHandByKey.set(key, (onHandByKey.get(key) ?? 0) + item.quantity);
  }

  const onOrderByKey = new Map<string, number>();
  for (const job of inbound) {
    const req = job.po?.requisition;
    if (!req) continue;
    const key = positionKey(req.part.partNumber, job.destinationBase.code);
    onOrderByKey.set(key, (onOrderByKey.get(key) ?? 0) + req.quantity);
  }

  // A position exists for any (part, base) with on-hand or on-order. Including
  // on-order-only keys means an inbound buy is visible as cover even before the
  // first unit lands on the shelf.
  const positions: StockPosition[] = [];
  const partsInPositions = new Set<string>();
  const allPositionKeys = new Set<string>([...onHandByKey.keys(), ...onOrderByKey.keys()]);
  for (const key of allPositionKeys) {
    const [partNumber, baseId] = key.split("@");
    const onHand = onHandByKey.get(key) ?? 0;
    const onOrder = onOrderByKey.get(key) ?? 0;
    partsInPositions.add(partNumber);
    positions.push({
      partNumber,
      baseId,
      onHand,
      // Omit onOrder when zero to match the optional-field shape of the sample.
      ...(onOrder > 0 ? { onOrder } : {}),
    });
  }

  // --- demand -------------------------------------------------------------
  // For each (part, base) with ≥1 event in the window:
  //   meanPerDay   = Σ qty / windowDays
  //   stdDevPerDay = POPULATION std-dev of per-DAY summed quantities across ALL
  //                  windowDays days (a day with no event contributes 0). The
  //                  zero-days are what make this a *volatility* measure: a part
  //                  that fails in rare bursts shows a high std-dev even at a low
  //                  mean, which is exactly what safety stock is sized against.
  // Bucket events into per-(part,base) per-day sums first.
  const dailyByKey = new Map<string, Map<string, number>>(); // key -> (dayKey -> qty)
  for (const ev of consumption) {
    const key = positionKey(ev.part.partNumber, ev.base.code);
    let days = dailyByKey.get(key);
    if (!days) {
      days = new Map<string, number>();
      dailyByKey.set(key, days);
    }
    const d = dayKey(ev.occurredAt);
    days.set(d, (days.get(d) ?? 0) + ev.quantity);
  }

  const demand: DemandProfile[] = [];
  for (const [key, days] of dailyByKey) {
    const [partNumber, baseId] = key.split("@");
    let total = 0;
    for (const q of days.values()) total += q;
    const meanPerDay = total / DEMAND_WINDOW_DAYS;

    // Population variance over the full window grid: Σ(x - μ)² / N, where the
    // (DEMAND_WINDOW_DAYS - days.size) silent days each contribute (0 - μ)².
    let sumSqDiff = 0;
    for (const q of days.values()) sumSqDiff += (q - meanPerDay) ** 2;
    // The window grid is exactly DEMAND_WINDOW_DAYS days, so days.size never
    // exceeds it; the guard is belt-and-braces against any clock/window skew.
    const zeroDays = Math.max(0, DEMAND_WINDOW_DAYS - days.size);
    sumSqDiff += zeroDays * meanPerDay ** 2;
    const stdDevPerDay = Math.sqrt(sumSqDiff / DEMAND_WINDOW_DAYS);

    demand.push({
      partNumber,
      baseId,
      meanPerDay: round3(meanPerDay),
      stdDevPerDay: round3(stdDevPerDay),
    });
  }

  // A stocked position with NO consumption history would otherwise be silently
  // dropped by planReorders (it skips positions lacking a demand profile),
  // hiding real on-hand stock from the worklist. Emit an explicit zero-demand
  // profile for any such position so it surfaces as "ok" (no demand ⇒ reorder
  // point 0 ⇒ never triggered) instead of vanishing.
  const demandKeys = new Set(demand.map((d) => positionKey(d.partNumber, d.baseId)));
  for (const pos of positions) {
    const key = positionKey(pos.partNumber, pos.baseId);
    if (!demandKeys.has(key)) {
      demand.push({ partNumber: pos.partNumber, baseId: pos.baseId, meanPerDay: 0, stdDevPerDay: 0 });
      demandKeys.add(key);
    }
  }

  // --- params -------------------------------------------------------------
  // One ReplenishmentParams per Part that appears in `positions` (planReorders
  // joins params by partNumber and skips positions with no params, so we emit
  // exactly the set that can be planned). Defaults fill untuned policy fields.
  const partsCatalogue = await prisma.part.findMany({
    where: { partNumber: { in: [...partsInPositions] } },
    select: {
      partNumber: true,
      description: true,
      leadTimeDays: true,
      serviceLevel: true,
      orderCost: true,
      holdingCostPerYear: true,
    },
  });

  const parts: Record<string, string> = {};
  const params: ReplenishmentParams[] = [];
  for (const part of partsCatalogue) {
    parts[part.partNumber] = part.description;
    params.push({
      partNumber: part.partNumber,
      leadTimeDays: part.leadTimeDays ?? DEFAULT_LEAD_TIME_DAYS,
      serviceLevel: part.serviceLevel ?? DEFAULT_SERVICE_LEVEL,
      // EOQ costs are genuinely optional: planReorder falls back to a lead-time
      // batch when they're absent, so we pass undefined rather than inventing a
      // cost basis. `?? undefined` normalises Prisma's `null` to `undefined`.
      orderCost: part.orderCost ?? undefined,
      holdingCostPerYear: part.holdingCostPerYear ?? undefined,
    });
  }

  // --- spend --------------------------------------------------------------
  // One SpendRecord per settled PO line.
  //   amount     = totalPrice
  //   category   = part.ataChapter ?? "Uncategorised"
  //   priority   = aogEvent.priority ?? "ROUTINE" (routine reqs have no event)
  //   baseId     = aogEvent.base.code ?? requisition.base.code ?? "—"
  const spend: SpendRecord[] = settledPOs.map((po) => {
    const req = po.requisition;
    const ev = req.aogEvent;
    return {
      supplierName: po.supplier.name,
      baseId: ev?.base.code ?? req.base?.code ?? "—",
      category: req.part.ataChapter ?? "Uncategorised",
      priority: toPriority(ev?.priority),
      amount: po.totalPrice,
    };
  });

  // --- deliveries ---------------------------------------------------------
  // One DeliveryRecord per DispatchJob whose provider maps to a valid core
  // ProviderKind (others skipped — they can't be charted as a known provider).
  //   declaredAt  = aogEvent.declaredAt ?? job.createdAt (need-raised time)
  //   promisedBy  = job.promisedBy ?? job.etaAt ?? job.createdAt (SLA target)
  //   deliveredAt = job.deliveredAt, else job.etaAt when status DELIVERED, else
  //                 undefined (still in flight — excluded from on-time stats)
  const deliveries: DeliveryRecord[] = [];
  for (const job of dispatchJobs) {
    const provider = fromDbToken(job.providerKind) as ProviderKind;
    if (!PROVIDER_KINDS.has(provider)) continue;

    const ev = job.po?.requisition?.aogEvent;
    const deliveredAt =
      job.deliveredAt ?? (job.status === "DELIVERED" ? job.etaAt ?? undefined : undefined);

    deliveries.push({
      provider,
      baseId: job.destinationBase.code,
      priority: toPriority(ev?.priority),
      cost: job.cost ?? 0,
      declaredAt: ev?.declaredAt ?? job.createdAt,
      promisedBy: job.promisedBy ?? job.etaAt ?? job.createdAt,
      ...(deliveredAt ? { deliveredAt } : {}),
    });
  }

  return {
    bases: basesOut,
    parts,
    baseLocations,
    positions,
    demand,
    params,
    spend,
    deliveries,
    source: "live",
  };
}

/**
 * Map the `@aog/core` reference scenario into `NetworkData`. Used when the DB
 * has no stock so the dashboards stay populated. `SAMPLE_NETWORK` is a readonly
 * `as const`, so we copy into fresh mutable arrays/objects to satisfy the
 * (mutable) `NetworkData` shape.
 */
function fromSampleNetwork(): NetworkData {
  return {
    bases: { ...SAMPLE_BASES },
    parts: { ...SAMPLE_PARTS },
    baseLocations: new Map(SAMPLE_NETWORK.baseLocations),
    positions: SAMPLE_NETWORK.positions.map((p) => ({ ...p })),
    demand: SAMPLE_NETWORK.demand.map((d) => ({ ...d })),
    params: SAMPLE_NETWORK.params.map((p) => ({ ...p })),
    spend: SAMPLE_NETWORK.spend.map((s) => ({ ...s })),
    deliveries: SAMPLE_NETWORK.deliveries.map((d) => ({ ...d })),
    source: "sample",
  };
}
