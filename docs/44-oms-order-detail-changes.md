# 44 — OMS order detail: what changed

Branch `feat/oms`, both repos. Checklist only — the reasoning is in the commit messages.

---

## API

| Endpoint | Change | Done |
|---|---|---|
| `GET /{portal}/orgs/:orgId/orders` | `projectId` + `projectName` → `project: { id, name, type }` | ✅ |
| `GET /{portal}/orgs/:orgId/orders/:orderId` | same | ✅ |
| `GET /vendor/orgs/:orgId/overview` (recent orders) | same — extends `orderSummarySchema` | ✅ |
| `POST /vendor/orgs/:orgId/orders/:orderId/shipments` | accepts `supplierPartNumber` on each item | ✅ |
| `PATCH /vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId` | same | ✅ |
| shipment item in every response | returns `supplierPartNumber` | ✅ |
| every shipment item, in and out | `shippedMpn` → `shippedMpnOrName` | ✅ |
| the three order endpoints above | `project` gains `bomType` — sourcing only, null otherwise | ✅ |
| `GET /{portal}/orgs/:orgId/orders/:orderId` (lines) | `unit` (text) → `uom` (snapshot); `packaging` (snapshot) added | ✅ |
| shipment item in every response | `unit` → `uom`; `packaging` text → snapshot | ✅ |
| `POST` / `PATCH` …/shipments | `packaging` (text) → `packagingId` (uuid); 400 `SHIPMENT_PACKAGING_INVALID` on an unknown or retired id | ✅ |
| `POST /vendor/orgs/:orgId/orders/:orderId/shipments` | accepts `packages` — the packing list is stated when the consignment is planned | ✅ |
| `GET …/shipments/:shipmentId` | returns `project: { id, type, bomType }` | ✅ |
| `POST …/shipments/:shipmentId/transitions` | **unchanged.** `ready` still accepts optional `packages`; only the client stopped sending it | — |

**Breaking.** The two repos merge together.

## ⚠️ Migration 0196

`shipped_mpn` → `shipped_mpn_or_name`. **Generated, not applied.** It runs FIRST of the four —
see **Runbooks §B**, which is the one place that says what to apply and when. Apply it the moment this
branch merges to main, not before and not long after:

| Rule | Why |
|---|---|
| Generate it **yourself**, interactively | `drizzle-kit` asks whether the column was renamed or dropped-and-recreated, and that prompt needs a TTY. Answer **rename** — dropping discards 186 live values. Command: `npm run db:generate -- --name rename-shipped-mpn-to-mpn-or-name` |
| Apply at merge, not during review | Applying from a branch that is later dropped leaves a row for a migration that exists nowhere, and its timestamp then hides every migration made before it (CLAUDE.md §4) |
| Re-run `db:status` immediately before applying | A held-back migration goes stale on the shared database: a teammate's apply moves the high-water mark past it and `db:migrate` then skips it while printing success. This has happened twice — see note 43 §Phase 5 |
| If it is skipped, **regenerate — never rename the file or edit `when`** | Drizzle compares the journal `when`, not the filename |
| Verify against the database, not the log line | `select column_name from information_schema.columns where table_name = 'shipment_items'` |
| Deploy both repos together | Until the column is renamed the API returns `shippedMpnOrName` from a column that does not exist |

## Backend

| File | Change | Done |
|---|---|---|
| `orders.schema.ts` | `project` object with `PROJECT_TYPES`; `supplierPartNumber` in and out | ✅ |
| `orders.repository.ts` | `innerJoin(projects)` on list + detail for `type`; `supplierPartNumber` in the row type and response select | ✅ |
| `orders.shipment.repository.ts` | `supplierPartNumber` in the row type and both write paths | ✅ |
| `orders.service.ts` | `supplierPartNumber` in both item mappings | ✅ |
| `orders.dto.ts` | `project` object; `supplierPartNumber` mapped | ✅ |
| `shipments.ts` (schema) | `shipped_mpn` → `shipped_mpn_or_name`, with why | ✅ |
| `inward.dispatch.ts` | renamed, incl. `shippedMpnOf` → `shippedMpnOrNameOf` | ✅ |
| `orders.challan.ts`, `stock.shipment.ts`, `backfill-shipment-stock.ts` | renamed | ✅ |
| `orders.schema.ts`, `orders.repository.ts`, `orders.dto.ts` | `project.bomType` — one line per select, `sourcing_projects` was already joined | ✅ |
| `inward.dispatch.ts` | `inward_lines.mpn` is written **only for a part line** — sourcing on an electrical or mechanical BOM. Was: everything but pcb | ✅ |
| `orders.shipment.repository.ts` | looks the project's `bomType` up once per dispatch and passes it to the receipt | ✅ |

## Frontend

| File | Change | Done |
|---|---|---|
| `oms.api.type.ts` | `project` object; `supplierPartNumber` on request and response | ✅ |
| `OrderDetailManager.component.tsx` | addresses + value ladder moved inside the Order Lines tab | ✅ |
| `OrderDetailManager.component.tsx` | header reduced to order number + badges | ✅ |
| `OrderDetailManager.component.tsx` | project, buyer, seller, ordered date into the ladder card, both parties labelled | ✅ |
| `CreateShipmentModal.component.tsx` | Supplier Part Number field, between Date Code and Supplier Lot Number | ✅ |
| `EditShipmentModal.component.tsx` | same | ✅ |
| `CreateShipmentModal.component.tsx` | prefills `shippedMpnOrName` from the order line for **all four** services — it used to blank the three whose line is named after the project | ✅ |
| `CreateShipmentModal.component.tsx` | label is `Shipped Item Name`, `(MPN)` appended only for a part line; placeholder follows | ✅ |
| `EditShipmentModal.component.tsx` | label `Shipped Item Name` — neutral, it has no project type | ✅ |
| `ShipmentDetailManager.component.tsx` | shows it only when it differs from what was ordered | ✅ |
| `OrdersTable.component.tsx`, `Home.page.tsx`, `PurchaseOrderPreviewModal.component.tsx` | read the `project` object | ✅ |

## Checks

| Check | Done |
|---|---|
| Backend typecheck | ✅ |
| Frontend typecheck + eslint | ✅ |
| `project` and `supplierPartNumber` confirmed in the built OpenAPI document | ✅ |
| Clicked through in a browser | ☐ |

## `inward_lines.mpn` — who gets one

| project | bomType | before | now |
|---|---|---|---|
| sourcing | electrical / mechanical | the MPN | ✅ unchanged |
| sourcing | other | the material's **name** | `null` |
| fab | — | `null` | ✅ unchanged |
| assembly | — | the product **name** | `null` |
| box build | — | the product **name** | `null` |

Nothing is lost by nulling: `description` always carries the line name,
`inward_lines_has_identity` is satisfied by `order_item_id`, and `iqc.repository.ts` already
coalesces `mpn` to `description`. `componentId` is unaffected — it matches on the shipped value
before this decision, so a part inside an `other` BOM still links to the catalogue. The two
places that show a blank are the GRN label and a GRN filename, both cosmetic.

---

## UOM and packaging as snapshots

Every checkout hardcoded `unit: 'NoS'` — all four, including sourcing, which has a real `uom`
snapshot on `bom_quote_offers` and threw it away. Packaging was worse: `order_items` had no
column at all (it hid in `metadata` as the supplier's text), and `shipment_items.packaging` was
free text with no input on the dispatch form, so it was null on 177 of 186 rows.

The catalogue snapshot already exists at quote time for all four services — `{id, code, name}`
from `global_packagings`, and `{id, code, name, symbol, category}` from `global_uoms`. The chain
degraded it at checkout, twice. It is now carried through.

### Decisions

| Decision | Why |
|---|---|
| `uom` **replaces** `unit`, no text kept alongside | One fact, one column. All 308 existing rows are `NoS` → `uom-numbers`, so the backfill is deterministic |
| `shipment_items` gets **packaging only**, no `uom` | Packaging can differ from what was ordered (reel ordered, tube shipped). The unit cannot — 350 NoS ships as NoS — so a second copy could only disagree. Read it through `order_items` |
| Fab, assembly, box build: `uom` = the NoS snapshot, `packaging` = null | Same value they write today, just typed. Their `cost_breakdown` holds per-line uoms that can disagree (5 fab, 3 assembly, 5 box build offers carry more than one), and there is no principled way to collapse them into one order line — so the order declares what it is counted in, and the breakdown keeps the detail |
| One shared `DEFAULT_UOM_CODE` + `resolveDefaultUom` | Four contributors hardcoding the same literal is four places to drift. `sourcing.uplifts.ts` kept its own copy and now reads the shared one |
| Sourcing carries the real snapshots | `bom_quote_offers.uom` and `.packaging` — 4,370 of 6,092 offers have the packaging snapshot; the 376 offers with no `uom` fall back to the default |
| Dispatch takes `packagingId`, not text | The server resolves it against the active catalogue and freezes the snapshot — the same contract the quote write paths use. An id cannot be spelled `cut_tape` and `Reel` |
| Frontend shows no unit when the line has none | No `'pcs'` fallback on a display: a missing unit reads as missing |
| `supplier_packaging` stays for now | Removal parked — see Not done |

### Build

| Step | Done |
|---|---|
| `DEFAULT_UOM_CODE` + `resolveDefaultUom` in `uom.defaults.ts`, `findActiveSnapshotByCode` on the repo | ✅ |
| `order_items`: `unit` → `uom` jsonb, add `packaging` jsonb | ✅ |
| `shipment_items`: `packaging` text → jsonb snapshot | ✅ |
| `sourcing.checkout.ts` carries the real `uom` + `packaging` | ✅ |
| `fab` / `assembly` / `boxbuild` checkouts use the shared default, packaging null | ✅ |
| Backfill `uom` + `packaging` before the drop (`db:backfill-order-item-uom`) | ✅ |
| Dispatch prefills `packaging` from the order line | ✅ |
| Order + shipment API schemas, DTOs, repositories | ✅ |
| Frontend types, the unit label, the dispatch packaging field | ✅ |
| Migrations generated (**not** applied) | ✅ |
| Backend typecheck, frontend typecheck + eslint | ✅ |
| `OrderUomSnapshot` / `OrderPackagingSnapshot` confirmed in the built OpenAPI document | ✅ |
| Clicked through in a browser | ☐ |

### Backend files

| File | Change |
|---|---|
| `uom.defaults.ts` (new) | `DEFAULT_UOM_CODE`, `resolveDefaultUom(repo)` — throws 500 on a missing catalogue row, because a billed line must state what its quantity means |
| `uom.repository.ts` | `findActiveSnapshotByCode` — active-only, snapshot-shaped, by code not id |
| `sourcing.uplifts.ts` | `findCountUom` is now a thin call onto that; its duplicate `DEFAULT_UOM_CODE` is gone |
| `orders.ts` (schema) | `unit` dropped; `uom` + `packaging` jsonb added |
| `shipments.ts` (schema) | `packaging` text → jsonb snapshot |
| `sourcing.checkout.repository.ts` | selects the offer's `uom` and `packaging` |
| the four `*.checkout.ts` | `uom` from the offer (sourcing) or the shared default; `packaging` from the offer or null |
| `orders.schema.ts` | `OrderUomSnapshot` / `OrderPackagingSnapshot`; `uom` + `packaging` out; `packagingId` in |
| `orders.repository.ts`, `orders.dto.ts` | row types and mappings follow |
| `orders.service.ts` | `resolvePackagings` — one catalogue read per write, 400 naming an unknown or retired id |
| `orders.controller.ts` | wires `packagingRepo` |
| `inward.service.ts` | the order→inward prefill matches the enum on `uom.symbol` instead of the old free text |
| `payment.util.ts` | the parked invoice mapper prints `uom.symbol` into `invoice_items.unit`, which is still text |
| `enums.ts`, `inward.ts`, `uom.ts`, `constants.ts` | comments that named `order_items.unit` as live |

### Frontend files

| File | Change |
|---|---|
| `oms.api.type.ts` | `UomSnapshot` / `PackagingSnapshot`; `uom` + `packaging` on the line and the shipment item; `packagingId` on the input |
| `CreateShipmentModal.component.tsx` | Packaging select, prefilled from the order line's form |
| `EditShipmentModal.component.tsx` | same, carried on save (`items` replaces every line) |
| `ShipmentDetailManager.component.tsx` | prints `packaging.name` |
| `OrderDetailManager.component.tsx`, both modals | quantity prints the unit's symbol, nothing when the line has none |
| `NewInwardForm.component.tsx` | the PO prefill matches the receiving enum on `uom.symbol` |

## The dispatch form

### Packing list moved off `ready`

`ready` used to collect the package count and weight, which made the one step whose meaning is
"the boxes are packed" a data-entry screen. Counting them belongs with deciding what goes in
them, so `POST /shipments` now takes `packages` and `ready` is a confirmation.

**The API did not change.** `ready` still accepts optional `packages`, and its guard still reads
`input.packages ?? shipment.packages`, refusing with `PACKAGES_REQUIRED` when neither describes
packaging. Create supplies them, so an empty `ready` passes — and an older client that still
sends them keeps working.

| Change | Done |
|---|---|
| `createShipmentSchema` gains `packages`; service + repository write it onto the row | ✅ |
| `shipmentPackagesInputSchema` moved above `createShipmentSchema` — a `const` referenced before initialisation throws at module load, not at compile time | ✅ |
| Create modal asks for Package Count + Total Weight, and always sends them | ✅ |
| `ready` sends no payload; the modal shows what was packed and points at edit | ✅ |
| "Number of Boxes" → "Package Count" everywhere — not everything ships in a box | ✅ |

### One form, not two copies

Create and edit describe the same consignment and had drifted: edit rendered a four-column row
of bare placeholders against create's labelled grid, was missing Address Line 2 and Country
entirely, and called the same fields different names. Extracting the shared parts forced them to
agree.

| File | Holds |
|---|---|
| `ShipmentItemFields.component.tsx` | the per-line grid + `ShipmentPackagingFields` |
| `ShipmentAddressFields.component.tsx` | both addresses; `kind` selects only the wording |
| `ShipmentForm.ts` | `blankToUndefined`, `toShipmentItemPayload`, `toShipmentAddressPayload`, `usePackagingOptions`, `isPartLineProject` |

The two modals went from 1030 lines to 573. What is left in each is only what differs: create
picks which lines to include and bounds quantity by what is free; edit replaces every line and
hides the addresses behind a checkbox.

**A 400 this fixed.** Edit built its payload by spreading form state and normalising five of
eight optional fields, so `manufacturerLotCode`, `countryOfOrigin` and `packagingId` posted `''`.
Every optional string is `min(1)` server-side and `packagingId` is `.uuid()` — `nullish` admits
null or absent, never empty — so an edit that changed nothing but a quantity was refused. Both
forms now build each field explicitly through `toShipmentItemPayload`; a spread silently carries
whatever the form grows next.

**`isPartLine` now works in both.** It needed the project on the shipment response, which is why
`ShipmentDetail.project` was added. `isPartLineProject` is one predicate called from two places,
so a line that is a part on one screen is a part on the other by construction. No `name` on that
object: four joins for a string no consignment screen shows.

---

## Runbooks

**Two different procedures. Do not mix them up.**

| | When | Against which database |
|---|---|---|
| **A — Reviewing locally** | while this PR is open | **your own container**, never the shared one |
| **B — Before merging to main** | the moment the PR is approved and about to merge | the shared database, once |

The whole reason A exists is that applying a branch's migrations to a database everyone shares
is the failure CLAUDE.md §4 describes: a migration applied from a branch that is later dropped
leaves a row recorded for a file that exists nowhere, and its timestamp then hides every
migration generated before it. Reviewing costs nothing if you do it on a copy.

---

### A — Reviewing this PR locally

**Nothing here touches the shared database.** Run from `xor-enterprise-backend-demo` unless
stated.

| # | Command | What it should say |
|---|---|---|
| 1 | `git checkout feat/oms && npm install` | — |
| 2 | `docker compose up -d` | starts `xor-dev-postgres` on **5433** (pgvector image — README §3) |
| 3 | create `.env.local` with `DATABASE_URL=postgres://postgres:postgres@localhost:5433/xor_dev` and `PGSSL=false` | loaded ahead of `.env`, so nothing else needs changing |
| 4 | `pg_dump` the shared DB → `docker cp` → `pg_restore` (README §3c) | 132 tables, 0 errors |
| 5 | `npm run db:status` | `the journal leads the database` |
| 6 | apply **0196** and **0197** only | 2 applied. Drizzle has no "apply up to N" — copy `migrations/` to a scratch dir, delete the `0198`/`0199` `.sql`, their `meta/*_snapshot.json` and their `_journal.json` entries, and point the migrator at the copy |
| 7 | `npm run db:backfill-order-item-uom` | dry run: **308** lines mappable from `NoS`, and a warning for the 9 `cut_tape` / `Reel` rows 0198 discards |
| 8 | `npm run db:backfill-order-item-uom -- --apply` | `uomWritten: 308`, `packagingWritten: 165` |
| 9 | `npm run db:migrate` | applies **0198** and **0199**, 2 applied |
| 10 | `npm run typecheck` | clean |
| 11 | `npm run dev`, then `curl localhost:3000/ready` | `{"status":"ready","db":true}` |
| 12 | in `xor-enterprise-frontend-demo`: `npm install && npx tsc --noEmit && npx eslint src` | clean; its `.env` already points at `localhost:3000` |

#### What to verify by hand (still local)

| Check | Expected |
|---|---|
| `select count(*), count(uom), count(packaging) from order_items` | `308 / 308 / 165` — every packaging on a component-sourcing line, fab/assembly/box build null |
| `\d shipment_items` | `packaging` is **jsonb**; `order_items.unit` is gone |
| An order's lines on the OMS screen | quantity prints the unit symbol (`nos`); a line with no uom prints nothing, never `pcs` |
| Create a draft consignment | Packaging picker prefilled from the order line on sourcing lines, blank on the other three; Package Count + Total Weight present |
| Edit that consignment, change only the quantity, save | **200**, not a 400 naming `manufacturerLotCode` / `countryOfOrigin` / `packagingId` |
| Mark it ready | no form — a line reading "Packed: N packages, W kg" |
| Both modals side by side | identical fields, order and labels |
| A sourcing project on an electrical or mechanical BOM | label reads `Shipped Item (MPN) Name` in **both** modals; everything else reads `Shipped Item Name` |

---

### B — Before merging to main

**Run this once, at merge, against the shared database — not during review.** Not before (a
dropped branch leaves an orphan row), and not long after (the migrations go stale, see below).

Deploy both repos together: until the columns exist the API selects `order_items.uom` from a
column that does not.

| # | Step | Expect |
|---|---|---|
| 0 | `npm run db:status` | read it **immediately before** applying, not from an earlier run |
| 1 | `npm run db:migrate` applying **0196** and **0197** only | 2 applied |
| 2 | `npm run db:backfill-order-item-uom` | dry run first — 308 mappable, 9 shipment rows warned |
| 3 | `npm run db:backfill-order-item-uom -- --apply` | `uomWritten: 308`, `packagingWritten: 165` |
| 4 | `npm run db:migrate` | applies **0198** and **0199**, 2 applied |
| 5 | `npm run db:status` again | journal and database level |
| 6 | verify against the DB, not the log line | `select column_name, data_type from information_schema.columns where table_name in ('order_items','shipment_items') and column_name in ('unit','uom','packaging')` |

Stopping after 0197 needs a trick, because `drizzle-orm`'s migrator has no "apply up to N":
copy `migrations/` to a scratch directory, delete the `0198`/`0199` `.sql` files, their
`meta/*_snapshot.json` and their `_journal.json` entries, and point a throwaway script's
`migrationsFolder` at the copy. The repo is never touched.

#### Why four migrations and not one

`text → jsonb` cannot be altered in place: Postgres refuses `ALTER COLUMN ... SET DATA TYPE
jsonb` without a `USING` clause **even on an empty table**, and drizzle emits it without one. So
`shipment_items.packaging` is dropped and re-added rather than converted. The backfill sits
between 0197 and 0198 because that is the only window where both `uom` and the `unit` it is
derived from exist — run it earlier and the column does not exist, later and the source is gone.
Both fail loudly rather than quietly doing nothing.

#### Rules that apply to all four

| Rule | Why |
|---|---|
| Re-run `db:status` immediately before applying | A held-back migration goes stale on a shared database: a teammate's apply moves the high-water mark past it, and `db:migrate` then skips it while printing success. This has happened twice — see note 43 §Phase 5 |
| If one is skipped, **regenerate — never rename the file or edit `when`** | Drizzle compares the journal `when`, not the filename |
| Generate 0196 **yourself, interactively** if it is ever regenerated | `drizzle-kit` asks whether the column was renamed or dropped-and-recreated, and that prompt needs a TTY. Answer **rename** — dropping discards live values |
| Verify against the database, not the log line | `db:migrate` reports how many it applied, which is the quickest first check, but the column list above is the proof |

Rehearsed on 29 Oct 2026 against a restored copy of the shared database: all four applied, 308
uom snapshots and 165 packaging snapshots written.

**Data loss, deliberate:** step 2 discards the nine free-text `shipment_items.packaging` values
— `cut_tape` ×5 and `Reel` ×4, on test consignments. There is no lossless path (see the `USING`
note above), the column had no consumer but its own display, and the dispatcher now picks the
form from the catalogue. The backfill script reports them before they go.

The rest of the migration rules — apply at merge not during review, re-run `db:status` first,
regenerate rather than rename, verify against the database — are in the section above and apply
to all three.

## Not done

| Item | Note |
|---|---|
| Link the project from the OMS screens | `project.type` was added for this; nothing navigates to it yet |
| `countryOfOrigin` has no input | Both forms carry it and both post it, but neither renders a field — so it is always absent |
| `invoice_items.unit` is still loose text | The parked invoice mapper prints `uom.symbol` into it. Repointing that column at the catalogue is its own change |
| Consignment detail inline under the list | Built, then reverted — rows still open their own page |
| Apply the rename migration | Generated at merge by hand (TTY prompt); see the migration section above |
| Per-LINE part detection | `bomType` is per project, so an electrical BOM holding a consumable still reads as a part line. The per-line signal would be the offer's MPN at checkout; `metadata.mpn` is read by `stock.shipment.ts` and written by nobody |
| The 10 legacy `Component` order lines | Pre-date the checkout fix that now 422s an unidentified line. Prefill will carry `Component` through on those; visible and editable |
