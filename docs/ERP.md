# ERP integration — mirror, don't rebuild

> Status: **implemented** (`packages/core/src/erp`, `apps/web/app/erp`,
> `apps/web/lib/erp.ts`), unit-tested with an injected fetch, **gated off by
> default** — with no `ERPNEXT_*` environment variables set, the connector is
> `null` and the feature is visible but inert, exactly the Phase-3
> regulatory-gating pattern.

The architecture opened with a refusal: ERPs are a solved, commoditized
category, and rebuilding one is years of undifferentiated work (see
[ARCHITECTURE §1](./ARCHITECTURE.md)). This is where that bet pays off. The
platform stays the **operational** system — the time-critical AOG loop,
custody, sourcing, dispatch — and an adopted ERP (**ERPNext**, the open-source
reference) becomes the **financial system of record**, kept current by an
outbound mirror. We never read ERP state back into the operational flow: the
ERP is *informed*, not authoritative over operations. Finance gets its ledgers
without the AOG clock ever waiting on them.

## The seam, again

The integration follows the same shape as every other boundary in the system:
one small interface, pure planning logic, pluggable implementations.

```ts
interface ErpConnector {
  readonly id: string;
  ping(): Promise<boolean>;
  push(doc: ErpDoc, existing?: ErpSyncState): Promise<ErpPushResult>;
}
```

`SupplierConnector` abstracts a quote source, `FulfillmentProvider` abstracts a
delivery mode, `ErpConnector` abstracts a system of record. A connector only
answers "are you reachable?" and "push this one document" — and it must never
throw; failures come back as `status: "failed"` results. Everything clever
lives above it, in two pure functions ([`erp/sync.ts`](../packages/core/src/erp/sync.ts)):

- **`planSync(docs, state)`** decides what to do with each document. A stable
  content hash (`hashDoc`: recursively key-sorted JSON canonicalisation +
  FNV-1a — change *detection*, not cryptography) is compared against the hash
  from the last successful push: unchanged documents **skip**, changed ones
  **update** in place via the remembered ERP-side id, new ones **create**.
  Repeated runs are therefore idempotent — syncing twice is safe and the
  second run is mostly skips.
- The plan is ordered in **dependency tiers**, because an ERP rejects a
  Purchase Order naming an unknown Supplier: suppliers & items first, then
  purchase orders, then purchase receipts.
- **`runSync`** executes the plan sequentially and contains failures: a
  document whose dependency doesn't *exist* ERP-side — its create failed this
  run, or nobody has ever synced it — is failed fast with a clear error
  instead of being pushed as an orphan for the ERP to bounce with a 4xx. A
  failed *update* of a dependency that already exists doesn't block anything
  (the document is there, merely stale), and skips are never gated at all.
  The cascade is explicit, never half-created.

## What gets mirrored

| Platform document | ERPNext DocType | Notes |
| --- | --- | --- |
| `Supplier` | Supplier | kind (OEM/distributor/broker) carried in `supplier_type` |
| `Part` | Item | part number, manufacturer, serialized flag |
| `PurchaseOrder` (approved/ordered/received) | Purchase Order | lines, total, dates, priority |
| `GoodsReceipt` | Purchase Receipt | **condition code + airworthiness cert type/ref as `aog_*` custom fields** |

The last row is the aviation non-negotiable from
[ARCHITECTURE §5](./ARCHITECTURE.md): condition and certificate references have
no native ERPNext home, so they ride in custom fields *verbatim* — they are
load-bearing for airworthiness and must never be approximated into the closest
stock field.

The first concrete connector,
[`ERPNextConnector`](../packages/core/src/erp/connectors/erpnext.ts), speaks
ERPNext's uniform resource API (`/api/resource/<DocType>`, token auth), which
keeps the mapping mechanical. `toErpNextPayload` is pure and exported, so the
field contract is testable — and readable by the ERP side — without any HTTP.

## Configuration — gated by default

```bash
ERPNEXT_URL=https://erp.example.com
ERPNEXT_API_KEY=...
ERPNEXT_API_SECRET=...
```

`erpConnectorFromEnv()` returns a connector only when **all three** are set;
otherwise it returns `null` and the entire feature is inert. This is the same
discipline that kept the autonomous providers visible-but-gated until a
jurisdiction was cleared in Phase 3: the code path exists, the UI shows its
state honestly, and nothing fires until an operator deliberately enables it.

## The /erp dashboard

`apps/web` → **/erp** shows the mirror's health at a glance: whether a
connector is configured (and which), per-document-kind synced / pending /
failed counts, the current failure list with errors, the last sync time, and a
**"Sync now"** action. The same trigger is exposed programmatically at
`/api/erp/sync` (`apps/web/app/api/erp/sync/route.ts`): GET returns the
current posture, POST runs one sync pass — used by the pilot harness and, like
every route in this app, **unauthenticated**, so don't expose the deployment
to the open internet. `apps/web/lib/erp.ts` projects Prisma rows into the
wire-neutral `ErpDoc` shapes — the same edge-projection pattern
`apps/web/lib/network.ts` uses for the planning/analytics dashboards, so the
domain layer never sees the database. Sync state persists in the
`ErpSyncRecord` Prisma model (unique on `entityKind`+`entityId`, holding the
ERP-side `externalId`, the `docHash` last pushed, and a `SYNCED`/`FAILED`
status with the last error).

## Piloting the mirror

**Local end-to-end rehearsal.** `npm run pilot:erp` runs the whole pipeline
over real HTTP without needing an ERPNext deployment: it spins up an isolated
pilot database, a Frappe-API-shaped stub, and the app on a side port, then
walks the lifecycle — initial sync, idempotent re-run (all skips), a local
edit drifting the hash into an update, and an injected failure followed by
retry recovery. It proves Prisma → projection → `planSync`/`runSync` →
connector → HTTP and back, end to end; what it cannot prove is a real
instance's validation rules.

**Real-instance checklist.** A stock ERPNext can't take the mirror's
documents as-is: it lacks the `aog_*` custom fields (Frappe silently *drops*
unknown fields, losing the cross-references rather than erroring) and its
`supplier_type` options are narrower than ours (that one it does reject). To
pilot against a live instance:

1. In ERPNext, create an API key pair for a user with System Manager-level
   permissions (My Settings → API Access).
2. Set `ERPNEXT_URL`, `ERPNEXT_API_KEY`, `ERPNEXT_API_SECRET`.
3. Run `npm run pilot:erp:provision`
   ([`scripts/erp-pilot/provision.mjs`](../scripts/erp-pilot/provision.mjs)).
   It creates the ten `aog_*` Custom Fields (read-only `Data` fields on
   Supplier, Item, Purchase Order and Purchase Receipt) and a Property Setter
   widening `Supplier.supplier_type` to accept OEM/DISTRIBUTOR/BROKER
   alongside the stock options. Idempotent — it checks before creating, so
   re-running is safe. `--dry-run` prints the plan without writing.
4. Trigger a sync: **"Sync now"** on /erp, or `POST /api/erp/sync`.

Two caveats to know about:

- The `supplier_type` widening is a Property Setter (an instance-level
  customisation), so an ERPNext admin "reset to defaults" on the Supplier
  DocType would silently revert it — re-run the provision script after any
  such reset.
- `toErpNextPayload` does not yet fill ERPNext's *native* mandatory fields —
  a Purchase Order carries no `supplier` Link or `company`, a Purchase
  Receipt has no `items` rows, and Supplier/Item lack
  `supplier_group`/`item_group`/`stock_uom` — so expect the first live sync
  to hit `MandatoryError`s until the mapping grows those fields. The stub
  deliberately doesn't enforce them (it validates what the *connector*
  branches on, not ERPNext's full schema); growing the mapping is the first
  deliverable of the live pilot itself.

## Honest limitations

- **Outbound only.** No inbound webhooks or backflow — the ERP is informed,
  not authoritative over operations. If finance edits a mirrored PO in
  ERPNext, this platform neither knows nor cares; reconciliation inbound is a
  future, separate decision.
- **Single-line POs.** A purchase order is mirrored as one line derived from
  its requisition, matching how POs are actually raised here today.
- **No deletion propagation.** Documents removed locally are not retracted
  from the ERP.
- **Tested against the documented REST shape, not a live instance.** The
  connector is unit-tested with an injected fetch, and the full pipeline is
  now additionally rehearsed end-to-end over real HTTP against a
  Frappe-API-shaped stub (`npm run pilot:erp`), with a provisioning script
  (`npm run pilot:erp:provision`) that readies a stock instance for the
  mirror's custom fields and supplier-type options. Validation against a
  *live* ERPNext deployment — its permission model, server-side validations,
  real naming series — remains outstanding.

## Adding a second ERP

The point of the seam: adopt a different ERP and nothing above the connector
changes. Implement `ErpConnector` for the new system (its `push` mapping is
the whole job — `planSync`/`runSync`, hashing, tiers and failure gating are
already done), construct it from whatever configuration it needs, and hand it
to the same sync runner the dashboard's "Sync now" calls. ERPNext is a
reference implementation, not a dependency.

See also: [ROADMAP.md](./ROADMAP.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) ·
[PHASE4.md](./PHASE4.md).
