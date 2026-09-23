# 35 — Global Inventory: material master, stock positions and the movement ledger

**Status:** plan, not implemented. No code written, no schema changed, no migration generated.
For review before any schema work, because the grain of a stock position is the one decision
every later table, endpoint and migration inherits.
**Scope:** the replacement of `inventory_items` / `inventory_item_packagings.stock` with a real
inventory model — one canonical material identity, one stock position per fully-qualified
physical situation, one append-only movement ledger, and exactly one code path that may change a
quantity.
**Source of truth for the requirements:** `End To End (XOR ENT).docx`, Part 1 (Global Inventory),
§§3–12. Where this document departs from the specification it says so and why.

| Spec section                              | Where it is answered here          |
| ----------------------------------------- | ---------------------------------- |
| §3 Masters (item, location, owner, party) | §4                                 |
| §4.1 Opening stock                        | §12.1 phase 2                      |
| §4.2 Availability and exclusions          | §9                                 |
| §4.3–4.5 Movement, custody, commitment    | §5, §6, §12.1 phase 3              |
| §4.6 Planning, coverage, ageing           | §12.1 phase 4                      |
| §4.7 Inventory audit / reconciliation     | §6.3                               |
| §4.8 Control tower                        | §12.1 phase 4                      |
| §5 Prohibited simplifications             | §2, §13                            |
| §6 Transactional accounting walkthrough   | §10.1                             |
| §7 Integration contract                   | §7                                 |
| §8 Terminology                            | §9                                 |
| §9 Dependency order                       | §12.1                              |
| §10 Acceptance demonstrations             | §12.2                              |
| §11 Plant decisions still owed            | §13                                |

---

## 1. Where the system stands

### 1.1 The masters exist and nothing references them

| #   | Capability                                          | Tables                                                    | State                    |
| --- | --------------------------------------------------- | --------------------------------------------------------- | ------------------------ |
| 1   | Plant and warehouse masters                         | `plants`, `warehouses`                                    | built, unreferenced      |
| 2   | Storage grid, zone → aisle → rack → shelf → bin     | `zones`, `aisles`, `racks`, `shelves`, `bins`              | built, unreferenced      |
| 3   | Per-org unit of measure master                      | `uoms`                                                    | built, unreferenced      |
| 4   | Per-org gap-free code allocation                    | `org_code_sequences`                                      | built, serving 1–2       |
| 5   | Global MPN catalog                                  | `components`                                              | built                    |
| 6   | Receiving up to the quality decision                | `inwards`, `grns`, `grn_lines`, `iqc_tasks`                | built                    |
| 7   | **A material master that is not an MPN**            | —                                                         | **nothing**              |
| 8   | **A stock quantity that names a place**             | —                                                         | **nothing**              |
| 9   | **A movement ledger with a signed quantity**        | —                                                         | **nothing**              |
| 10  | **Lot / serial identity, containers, reservations** | —                                                         | **nothing**              |

`uq_bins_id_org` was created with the comment "the composite-FK target for stock: a quantity names
`(bin_id, org_id)`" and to this day has no referring foreign key. `uoms` was built to supersede the
`unit_of_measure` pgEnum and no column has been repointed at it. Both are waiting for this document.

### 1.2 What stands in for inventory today

`src/db/schema/inventory.ts` holds four tables:

- `inventory_items` — part identity keyed `(org_id, mpn_key)` with `mpn_key` **NOT NULL**, plus a
  free-text `location` column.
- `inventory_item_packagings` — `stock integer NOT NULL DEFAULT 0` is the entire quantity model: one
  unitless number per (part, packaging form), alongside the genuinely commercial `supplier_part_number`,
  `moq`, `lead_time_days`, `currency` and `price_breaks`.
- `inventory_item_events` — a narrative log with no quantity column, no signed delta, no
  source-document foreign key, and `event_type` as open `text`.
- `inventory_part_number_sequences` — the internal part number allocator.

### 1.3 Four facts that shape this plan

1. **`unique (inventory_item_id, packaging)` is a hard structural blocker, not an inconvenience.**
   While that constraint stands, one part cannot be held in two bins, two lots, two quality states,
   two ownerships or two custodies at the same time, because there is exactly one row available to
   hold the number. No amount of service code recovers a dimension the key has collapsed.

2. **`mpn_key NOT NULL` excludes most of what a material master must hold.** A PCB, an enclosure, a
   consumable, a sub-assembly, a service item and a variant template have no manufacturer part
   number. Evolving `inventory_items` in place would mean backfilling a synthetic `mpn_key` for each
   of them — inventing a fake MPN, which is exactly the conflation the spec's terminology section
   forbids.

3. **The only posting path that exists credits stock in place, and cannot be trusted to reverse.**
   `iqc.repository.executeReleaseTransaction` does `stock + passedQty` through an
   `onConflictDoUpdate` on `(inventory_item_id, packaging)`, with `packaging as any`, a hardcoded
   `currency: 'INR'` and a `price_breaks` of `[{ qty: 1, unitPrice: 0 }]`. `grn.repository.cancel()`
   undoes it by casting `details->>'quantity'` out of the event log and filtering on
   `details->>'grnId'`. A manual correction is an absolute `PATCH { stock: N }` logged as
   `packaging_updated`, which that replay does not recognise — so a corrected balance is reversed
   with a number that was never the delta. There is also a live double-post window: `approveTask`
   checks `task.status === 'approved'` in application code and then calls the release, whose task
   UPDATE carries no status predicate.

4. **The repo already wrote down the row that is missing.** `src/db/schema/grn.ts`:
   _"When posting-to-stock lands it needs a row of its own anyway — one that names the package, the
   shelf record and the quantity moved — and that row, not this one, is where the resolution belongs,
   since it is also the only honest record of WHEN stock moved."_ `stock_movements` in §6.2 is that
   row. This plan discharges an acknowledged debt; it does not introduce a new concept.

---

## 2. Decisions locked

| #   | Decision                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **New tables; the old inventory feature is retired.** `materials`, `stock_positions` and `stock_movements` are introduced; the four `inventory_*` tables are dropped once every caller is repointed.   |
| D2  | **Clean slate.** There are no real balances to preserve, so there is no backfill and no attempt to parse `inventory_items.location`. This is what permits a drop rather than a loosening of constraints. |
| D3  | **Ledger plus materialised position.** `stock_movements` is the append-only truth; `stock_positions.quantity_base` is a projection of it maintained in the *same* transaction under `SELECT … FOR UPDATE`. |
| D4  | **A stock quantity names a bin.** `stock_positions.bin_id` is NOT NULL. This signs off what `docs/32` §4.4 left as "assumed, still to be signed off", and carries its consequence: creating a warehouse creates its system bins. |
| D5  | **Integer quantities in the material's base unit, everywhere.** A conversion that does not land on a whole base quantity is refused, not rounded.                                                      |
| D6  | **No field named `available`, in any table, response or DTO.** On-hand, eligible and projected are three different questions with three different shapes (§9).                                          |
| D7  | **One posting path.** A single service function is the only code in the repository that may change a quantity, custody, commitment or eligibility. Routes are leg builders that delegate to it.         |
| D8  | **Retirement, never deletion.** Every master carries a status enum. There is no DELETE route for anything that has appeared in a movement.                                                              |

---

## 3. The three-layer model

```
Layer 1  masters            materials, item_groups, material_uoms, party_materials,
                            material_packagings, containers, lots, serials
                            — saving one of these creates NO stock, ever

Layer 2  posted events      stock_transactions (the document)
                            stock_movements    (its signed legs — the ledger)
                            stock_positions    (the projection of the ledger)
                            stock_reservations (open commitments)
                            — ONLY these change quantity, custody, commitment or eligibility

Layer 3  derived reads      on-hand, eligible, projected, shortages, ageing, FEFO,
                            readiness, control tower
                            — no stored numbers of their own; composed from layer 2
```

The layers are not documentation. The reason they are worth naming is that every failure mode in
§1.3 is a layer violation: `inventory_item_packagings` is a layer-1 row carrying a layer-2 number,
which is why a price edit and a stock movement are the same UPDATE today.

---

## 4. Layer 1 — the masters

### 4.1 `materials` — the canonical item

The change that matters is small to write and wide in consequence: **`name` is NOT NULL and
`mpn_key` is nullable**, unique only among the rows that have one via a partial index
`WHERE mpn_key IS NOT NULL`. That single difference is what lets a PCB, an enclosure, a consumable,
a sub-assembly, a service item or a variant template be a row at all.

What it carries beyond identity:

- `base_uom_id` **NOT NULL**, composite FK to `uoms(id, org_id)`. Every quantity anywhere in the
  model is an integer in this unit. A service rule refuses a `packaging`-category unit here, because
  two reels of 5,000 is 10,000 pcs with packaging `reel` — never `2 reel`.
- `material_code` / `material_code_key`, server-allocated from `org_code_sequences` inside the
  inserting transaction and never supplied by the caller. Same reason `internal_part_number` was: a
  part that arrives and that nobody listed must still get a row rather than fail the delivery.
- `stock_bearing` and `is_template` + `template_material_id`, with
  `CHECK NOT (is_template AND stock_bearing)` — a template holds no stock and is never transacted.
  The concrete variant is itself a material row pointing at its template, so there is no second
  identity table.
- `tracking_method` (`none` | `batch` | `serial`), shelf-life policy including
  `min_remaining_shelf_life_days`, ESD and MSL flags, the storage temperature band, and
  `inspection_required`.

**The identity lock.** `tracking_method` becomes immutable once any movement names the material.
The question the service asks is `EXISTS (SELECT 1 FROM stock_movements WHERE material_id = …)` —
deliberately **not** `quantity_base > 0`. Zero current stock does not remove historical use, and a
material that once moved as batch-tracked has batch numbers in its history that a later switch to
`none` would orphan. This is the spec's §3.9 rule, and it is why the lock derives from evidence
rather than from a flag someone can clear.

### 4.2 `item_groups`

A per-org hierarchy (`parent_group_id`) whose reason for existing is the defaults a new material
inherits: base unit, tracking method, inspection requirement. The defaults are **copied at creation,
not referenced**, so retyping a group does not silently change what an existing material *is*. A
group is a classification, never a substitute list.

### 4.3 `material_uoms` — why the factor belongs to the material

This is the sharpest point in the specification and the easiest to get wrong. A global `uoms` row
called `reel` establishes no conversion, because **a reel of item A is 1,000 pieces and a reel of
item B is 5,000**. So the factor lives on `(material, unit)` and nowhere else.

Two details that follow:

- The factor is a **rational pair**, `factor_numerator` / `factor_denominator`, not a float. One
  dozen is `12/1`; a box of three dozen is `36/1`; a conversion that involves a third stays exact.
  A float factor is how a quantity acquires a fractional tail that then fails an integer check for
  reasons nobody can explain.
- A **conversion that does not land on a whole base quantity is refused at posting**, not rounded.
  2.5 reels of 1,000 is 2,500 pieces and is fine; 1.5 pieces is not a thing that can be stored. The
  commitment `src/shared/constants/constants.ts` already makes about base units — "2.5 kg cannot be
  stored, 2500 g can" — is what makes the integer column safe.

A corrected factor is a **new row with the old one disabled**, not an UPDATE, so the partial unique
index is over the active rows only. The protection against a corrected factor rewriting history is
the conversion snapshot on each movement leg (§6.2), not a date range here; two mechanisms for one
guarantee is how they drift apart.

### 4.4 `party_materials`

What the supplier or customer calls our item, with their revision, their unit and effective dates.
It is a **lookup only** — resolving a party code can never create a second balance, which is why
this table has no quantity column at all. It is where `inward_lines.cpn` and
`material_packagings.supplier_part_number` stop being loose per-document strings.

### 4.5 `material_packagings` — where the commercial half survives

Everything `inventory_item_packagings` held **except the quantity**: packaging form,
`supplier_part_number`, `moq`, `lead_time_days`, `currency`, `price_breaks`. This is what keeps the
vendor-face availability search and the existing price ladder working after the old table is
dropped.

`unique (material_id, packaging)` is still exactly right *here*, and the contrast is the whole
point: on a price table a second row for the same packaging form would be two conflicting prices, so
uniqueness is correct; on a stock table it was two piles of the same part in different places, so
uniqueness was fatal. Quantity moving out is what lets `component_packaging` go back to describing
an orderable form rather than being half of a stock key.

### 4.6 `lots` and `serials`

`lots` is batch identity per `(material, lot_code)`: supplier lot, manufacturing date, expiry, date
code, country of origin, originating GRN line. It is what FEFO sorts on and what a recall groups by.
Today `grn_lines` carries the lot as a repeated **column** across three reels of the same lot; this
is the row those copies finally resolve to.

`serials` is one row per serialised unit, only for materials whose `tracking_method` is `serial`. A
serialised position always has `quantity_base = 1`, asserted by the posting path and by a CHECK.

### 4.7 `containers` — trays, reels, totes, pallets

A movable carrier with its own identity and its own code from `org_code_sequences`. This answers
`docs/32` §5, which deferred handling units and noted that no counter kind or prefix existed for
them.

**It is not a sixth level of the storage grid.** A grid level has one parent and never moves; a
container's `current_bin_id` changes on every move and is legitimately NULL while it is at the line
or in transit. Modelled as a grid level it could never be anywhere except in a bin, and relocating
it would be an UPDATE to a parent pointer with no event — the silent field edit the spec forbids.

**It holds no stock columns at all**, and that is the design rather than an omission. "Contents are
read-only on the save path" is then structurally true instead of a UI convention: there is no column
to write contents into, and the contents *are* `stock_positions` rows naming `container_id`. Five
consequences the implementation owes:

1. Refusing an attempted contents change takes **two** layers. A plain `z.object` passed to
   `validateBody` *strips* unknown keys silently, so the save would appear to succeed while ignoring
   the field — the opposite of the spec's demonstration, which requires the handler to reject. So
   the schema is `.strict()`, and on top of that an explicit refinement fires on any of `contents`,
   `items`, `quantity`, `materialId`, `lotId`, `serialNo` with a named error code, because
   `.strict()` alone yields a generic "unrecognized key" that the UI cannot explain.
2. `POST /containers` never accepts contents and never writes a position, so **"a new container
   starts empty" is a property of the code path**, not a default value someone can override.
3. `PATCH /containers/:code` refuses a `currentBinId` change while any position references the
   container. Relocating an occupied container is `POST /stock/container-moves`, which goes through
   the one posting path. This needs no special case: because `bin_id` is part of the position grain,
   a container move is an OUT leg from each old position and an equal IN leg into the new one,
   netting zero.
4. Retirement sets `status = 'disabled'` and is refused while the container holds stock.
5. There is **no DELETE route**, ever — historical usage prevents destructive deletion.

`capacity_quantity` always carries `capacity_uom_id`, because a capacity without a unit is not a
number. **NULL capacity means unknown, never unlimited:** a putaway that would need to check it is
refused unless the caller passes an explicit override with a reason, and the movement records the
override. `condition` exists to carry one specific rule — a damaged container blocks new placements
and raises an exception, and is **not** a quality rejection of its contents.

---

## 5. Layer 2 — the stock position

### 5.1 The grain

One row per distinct position identity, and the identity *is* the spec's dimension list:

`material_id` NOT NULL · `bin_id` NOT NULL · `container_id` · `lot_id` · `serial_id` ·
`owner_type` + `owner_org_id` · `custodian_type` + `custodian_org_id` · `project_id` ·
`quality_state` · `retention`.

Plus the numbers and two timestamps:

- `quantity_base bigint` with `CHECK (quantity_base >= 0)` — the negative-stock floor that
  `inventory_item_packagings.stock` does not have at any level. On-hand, in the material's base
  unit, **including** everything held, rejected, retained and expired.
- `reserved_base bigint` with `CHECK (reserved_base BETWEEN 0 AND quantity_base)`. Maintained in the
  same transaction as the reservation under this row's lock, so eligibility stays a single-table
  read and so two clients reserving the last 100 cannot both win even if a service check raced.
- `first_received_at` / `last_movement_at`, so ageing and slow-moving analysis do not scan the
  ledger.

### 5.2 Why `NULLS NOT DISTINCT` is load-bearing

Uniqueness is the **whole tuple**, and it must be declared `UNIQUE … NULLS NOT DISTINCT`. Five of
those columns are nullable, and under Postgres' default every NULL is distinct — so two rows for the
same lot-less, container-less, unassigned pile would both insert, and the balance would silently
split in two while every constraint still passed. It would also break the `ON CONFLICT` upsert the
posting path depends on. This is the single most likely way to get this table subtly wrong.

The server is Postgres 18 and the repo already does this deliberately:
`permission_groups_key_portal_org_uq` in `src/db/schema/permissions.ts` uses `.nullsNotDistinct()`
for the same reason, and `src/db/schema/boxbuild.ts` records the cases where a partial unique index
is the better answer instead. A single constraint is right here because there is one rule, not two —
and because the upsert needs a named conflict target, which a `COALESCE`-sentinel index cannot give.

### 5.3 `bin_id` NOT NULL, and the system bins that follow

There is no `zone_id`, `rack_id` or `shelf_id` on a position. Booking a quantity to "somewhere in
the building" is not expressible. `docs/32` §4.4 flagged this as assumed and unsigned; D4 signs it
off.

The consequence that section attached to it has to be honoured in the same phase: **creating a
warehouse creates its system bins in the same transaction**, allocating their codes from
`org_code_sequences`, so a stockroom with no shelving can still receive on day one. That needs
`bins.is_system_default` with a partial unique per warehouse, and a nullable `bins.purpose`.

`purpose` is a **putaway routing hint and never an eligibility input.** The spec is emphatic that a
warehouse named "Accepted" is not a quality decision; eligibility reads `quality_state` on the
position and nothing else. The two must never be inferred from each other. This is also the narrow,
justified answer to `docs/32` §4.5's open "functional vocabulary" question — narrow on purpose,
because it does not pre-empt the wider zone vocabulary that section left un-columned.

### 5.4 Retention is a position, not a subtraction

Accepted 100 with 5 retained is **two positions** — 95 `accepted / retention = false` and
5 `accepted / retention = true` — not one number with a subtraction applied. That is what
structurally prevents the double deduction the spec calls out in §3.9: the 5 was never part of the
95, so nothing can deduct it twice. A retained sample's *quality* decision is still `accepted`,
which is why retention is its own column rather than a seventh `quality_state`; collapsing them
would destroy the accept decision and leave a later QMS re-decision nothing to act on.

### 5.5 Ownership and custody

Two separate dimensions, deliberately:

- **Owner** — `own` | `customer` | `supplier`, with `owner_org_id` and
  `CHECK ((owner_type = 'own') = (owner_org_id IS NULL))`.
- **Custodian** — `internal` | `partner` | `in_transit`. A subcontractor holds custody without
  owning; those are not the same fact and a single column cannot carry both.

This is where free-issue material finally has somewhere to live: `owner_type = 'customer'` with the
receipt's `project_id`. Every sell-side read filters `owner_type = 'own'`, so **the invariant that an
org cannot quote parts it does not own has a column to read** instead of depending on the material
being absent from the table.

`project_id` on a position is a **hard assignment** (free issue sent in against a project), which is
a different thing from a reservation. Both exist and neither implies the other; NULL is the
unassigned global pool.

---

## 6. Layer 2 — the movement ledger

### 6.1 `stock_transactions` — the posted document

One row per physical event, whatever the entry point. `transaction_no` from a per-org
`stock_transaction_number_sequences` (the `grn_number_sequences` idiom — numbered per **org** and not
globally, because a movement is not a document the platform issues).

- `kind` is a **closed** pgEnum, unlike `inventory_item_events.event_type text`. Each member decides
  which legs are legal and which rules run, so an unrecognised value would be a posting that nothing
  validates.
- `source_type` / `source_id` / `source_line_id` is the stable source reference §7 of the spec
  requires — GRN line, IQC task, reservation, NCR, count sheet. Kept as `(type, id)` rather than one
  nullable FK per source, so a new source is not a migration.
- `idempotency_key` with `unique (org_id, idempotency_key)` (§7.3).
- `reverses_transaction_id` with `unique (org_id, reverses_transaction_id)` (§6.4).
- `status` is `posted` | `reversed`. **There is no `draft`.** An unposted intention is a row on its
  source document — an opening-stock batch, a handover — never a half-real ledger entry.

### 6.2 `stock_movements` — the signed legs

Append-only: no `updated_at`, and the repository exposes no update and no delete.

- `quantity_base` is **signed**. A transfer is two legs, `-from` and `+to`, in one transaction.
- The **full position identity** is carried on the leg as well as `position_id`, so history survives
  a position row that later reaches zero and is pruned.
- `balance_after` — the position's `quantity_base` once this leg applied, written under that
  position's lock. It makes reconciliation a single-row comparison instead of a replay, and it lets
  §10.1's custody table be reproduced as at any instant. It is only trustworthy because *every*
  writer holds the lock, which is precisely what the single posting path buys.
- `entered_quantity`, `entered_uom_id`, `conversion_numerator`, `conversion_denominator` — what the
  human actually typed and the factor actually used, present or absent as a set. §7 of the spec
  requires a posted transaction to retain quantity, UOM **and** conversion, so that a factor
  corrected next year does not rewrite what was posted today.

**Each kind declares whether its legs must sum to zero**, as data rather than as scattered `if`s:
`STOCK_TRANSACTION_LEG_RULES` in `src/shared/constants/constants.ts`, next to the enum it describes,
so a new kind cannot be added with no rule at all. `transfer`, `putaway`, `handover_*`,
`container_move` and `quality_disposition` must net zero; `opening_stock`, `receipt`, `consumption`,
`adjustment` and `count_adjustment` legitimately create or destroy quantity. A transfer that invents
ten pieces is therefore not expressible.

### 6.3 Why the balance is materialised as well as ledgered (D3)

The ledger is authoritative; `stock_positions.quantity_base` is a maintained projection. Four
reasons, in order of force:

1. **The spec's concurrency mandate needs a row to lock.** `SELECT … FOR UPDATE` requires an
   existing row. A purely derived balance has nothing to lock, so protecting "the last 100 pieces"
   would need `SERIALIZABLE` across the whole application, or an advisory lock over a hashed
   identity tuple — and a hashed tuple silently stops covering a dimension the day someone adds a
   column to the grain. That is the exact class of bug behind "disabling a button is helpful UX, not
   the enforcement boundary".
2. **Constraints only exist on rows.** `quantity_base >= 0` and `reserved_base <= quantity_base` turn
   oversell and over-reservation into transaction aborts. Derived-only means a negative balance is
   discoverable by aggregation *later*, which is how the current schema lost the plot.
3. **The §6 invariant becomes checkable rather than reconstructable.** "Physical custody plus
   cumulative consumption always accounts for the original 1,000" is one statement over positions
   grouped by `custodian_type` plus one over the ledger's consumption legs. Derived-only makes the
   left side a scan of the same growing ledger as the right.
4. **Read shape.** Control tower, shortages, ageing, readiness and the availability search all read
   positions, several of them cross-material. Aggregating an append-only ledger for each is the
   failure mode every ERP that tried it has had to undo.

The honest cost is that a projection can drift, so the **reconciliation ships with the table, not
later**: a read-only endpoint and a script that compute `SUM(quantity_base)` per position from
`stock_movements` and report every row that disagrees. Drift becomes a monitored number instead of a
rumour, and the ledger can always rebuild the projection.

### 6.4 Reversal

A `reversal` transaction pointing at the original through `reverses_transaction_id` — a real,
indexed link replacing `grn.repository.cancel()`'s `details->>'grnId'` jsonb scan. Three rules,
because each is a way to get reversal wrong:

- Its legs are read from the **original's movement rows and negated**, never recomputed from the
  source document, because the document may have changed since it was posted.
- **Whole transaction only.** A partial reversal has no stable identity — it breaks
  `unique (org_id, reverses_transaction_id)` — and a half-reversed event cannot be explained in a
  position's statement. A partly wrong receipt is reversed in full and re-posted.
- A reversal that would drive any touched position negative, or whose lot or serial has since been
  consumed, is **refused** with the blocking source reference rather than written. Today's code
  cannot refuse: `stock` has no `>= 0` check, so the subtraction simply succeeds and the balance
  goes negative.

Double reversal is a database error via the unique constraint, not something a status predicate in
an UPDATE's WHERE has to catch. A correction is reversal plus a fresh correct posting: two events,
both in history, no edit.

---

## 7. The single authoritative posting path (D7)

### 7.1 Shape

`src/features/stock/stock.posting.ts` — one factory taking its dependencies, exposing one
`post(tx, command)` where `command` is a discriminated union on `kind`.

It is a **service function, not a route**. That is what makes "one authoritative posting path
regardless of entry point" true rather than aspirational: IQC calls it in process with its own
transaction, and because `DbClient.transaction` returns `fn(this)` when already inside one, the whole
thing stays a single atomic unit. `POST /stock/transactions` is one caller among several;
`/receipts`, `/putaways`, `/transfers`, `/issues`, `/consumptions`, `/returns/*`, `/container-moves`
and `/adjustments` are thin **leg builders** that delegate. No other code in the repository touches a
quantity.

### 7.2 Order of operations, inside one transaction

1. **Idempotency first.** `INSERT INTO stock_transactions … ON CONFLICT (org_id, idempotency_key) DO
   NOTHING RETURNING *`. Nothing returned means select the existing transaction and return it. Doing
   this *first* means a retry short-circuits before any other work, and it makes the insert the
   arbiter rather than a prior read, so two simultaneous retries cannot both proceed. The
   transaction number is allocated here, in the inserting transaction, exactly as `allocateOrgCode`
   does — a rollback releases the number.
2. **Resolve the material** — active, stock-bearing, not a template.
3. **Convert** the entered quantity to base through `material_uoms`, refusing a non-integer result
   (D5). The unit itself is resolved through the existing `uom.service.resolveUsable(orgId, code)`,
   which already refuses an unknown or retired unit with its own error code, rather than
   re-implementing that check.
4. **Take the locks, sorting the legs by their serialised identity tuple first.** A position that
   exists is locked with `SELECT … FOR UPDATE`; one that does not is created *and* locked in a single
   statement by `INSERT … ON CONFLICT ON CONSTRAINT uq_stock_positions_grain DO UPDATE SET
   updated_at = now() RETURNING *`, which avoids the read-then-insert race. The sort is not
   tidiness: two concurrent transfers touching the same two positions in opposite orders deadlock,
   and that only shows up under load — so the ordering rule gets a comment in the code.
5. **Re-read the world under the locks** — quality state, expiry against the effective date, owner
   authorisation, identity requirement, reservations, container condition and allowances, and the
   bin's zone constraints. All of it read **now**, never trusted from the caller's payload. This is
   the spec's "at posting time the authoritative service must re-read current stock, quality and
   commitments".
6. **Assert** the kind's leg rule from `STOCK_TRANSACTION_LEG_RULES`, that nothing goes negative, and
   that nothing drops below its reservations.
7. **Write** — insert the movement legs with `balance_after`, update each position's `quantity_base`
   and `last_movement_at`, adjust `reserved_base`.
8. **Log and return.** `req.log.info({ orgId, transactionId, transactionNo, kind, legCount }, 'stock
   transaction posted')`, and return the **post-action authoritative quantities**, because the spec
   is explicit that the UI must not be asked to invent them.

### 7.3 Idempotency identity

Two regimes, each justified:

- **Caller-supplied** for human- and scanner-initiated commands: a stable event id, required on
  every consequential post. This is what preserves "two separate genuine receipts must remain
  possible" — a key derived from `(grnLineId, qty)` would make a legitimate second receipt of the
  same line impossible, which is the trap the spec names directly.
- **Service-derived** where the natural identity really is once-only: `iqc_release:<taskId>`,
  `grn_cancel:<grnId>:<originalTransactionId>`. A retried IQC approval cannot double the stock.

Scoped `(org_id, idempotency_key)` so two tenants' scanners cannot collide.
`payments.idempotency_key` is the in-repo precedent.

### 7.4 Concurrency

Nothing relies on a status read followed by a write. The protections, in order of how much they
carry:

| Mechanism                                        | What it makes impossible                                     |
| ------------------------------------------------ | ------------------------------------------------------------ |
| Row locks in a deterministic order               | lost updates, and deadlocks between two transfers            |
| `CHECK (quantity_base >= 0)`                     | a negative balance, at any level                             |
| `CHECK (reserved_base <= quantity_base)`         | two clients reserving the same last 100                      |
| `unique (org_id, idempotency_key)`               | a double submit                                              |
| `unique (org_id, reverses_transaction_id)`        | a double reversal                                            |
| A status predicate in the UPDATE's WHERE         | two concurrent IQC approvals both posting (§7.5)             |

### 7.5 The IQC release, rewritten

`postAcceptedStockToInventory` and the block that duplicates it inside `executeReleaseTransaction`
are both **deleted**. `iqc.service` instead builds a receipt command through a mapper in the IQC
feature and calls `post` once: the IQC feature owns the *translation*, the stock feature owns the
*posting*. `iqc.repository.ts` stops importing `inventoryItems`, `inventoryItemPackagings` and
`inventoryItemEvents` entirely, which is the architectural point — **quality decides, inventory
posts.**

Accepting 900 of 1,000 with 20 retained, 60 rejected and 40 still on hold becomes one transaction
with five legs:

| Leg | Position                              | Delta  |
| --- | ------------------------------------- | ------ |
| 1   | `unverified`, receiving bin            | −1,000 |
| 2   | `accepted`, `retention = false`        | +880   |
| 3   | `accepted`, `retention = true`         | +20    |
| 4   | `rejected`                             | +60    |
| 5   | `hold`                                 | +40    |

Net zero; physical total still 1,000; and "the retained sample is never double-deducted" needs no
code, because the 20 is a separate position that was never part of the 880.

**The double-post window is closed in the same change**: `ne(iqcTasks.status, 'approved')` goes into
the task UPDATE's WHERE and the posting happens only if a row came back — the shape
`grn.repository.cancel()` already uses deliberately, with its own comment that exactly one caller
can perform the transition.

### 7.6 The GRN cancel, rewritten

`cancel` stops casting jsonb. It selects the `stock_transactions` whose source is this GRN and which
nothing already reverses, then posts one `reversal` per original whose legs are the exact negation
of the original's `quantity_base` — a typed integer column, not a `details->>'quantity'` cast. Where
the material has since been consumed the reversal is refused with the blocking reference rather than
writing a negative balance.

### 7.7 Free issue, enforced in one place

The posting path reads `inwards.kind` through `grn_lines → inwards`. A receipt whose inward is
`free_issue` **must** carry `owner_type = 'customer'`, the inward's counterparty as `owner_org_id`,
and the inward's `project_id` — which `inwards_free_issue_has_project` already guarantees is
present. A caller passing `owner_type = 'own'` on a free-issue receipt is refused.

Neither IQC posting path looks at `inwards.kind` today, so free-issue material silently becomes
quotable stock. One refusal in one place is the only way that gets enforced once rather than in
every reader that might remember to check.

---

## 8. How plants, warehouses, zones → bins and uoms are actually used

### 8.1 The foreign key columns

`stock_positions` carries `bin_id` NOT NULL with a composite FK against `uq_bins_id_org` — the
target that has waited since the grid shipped. It carries **no `plant_id`**: a plant roll-up joins
through `warehouses`, because a denormalized copy would be a third thing to keep in step and
`warehouses.plant_id` is legitimately nullable for third-party and bonded storage.

`containers` carries a nullable `current_bin_id`. The nullability is the "movable, not a grid level"
statement (§4.7).

### 8.2 Putaway, and one reader for the placement context

The zone is where the environment lives, and a position names a bin, so every rule about ESD,
temperature and humidity is reached by walking the bin's ancestor chain. That walk happens in
**exactly one** repository reader, because receiving, putaway and transfer walking it independently
is how two of them eventually disagree.

It is a **bounded four-step LEFT JOIN, not a recursive CTE**: `src/db/schema/storage.ts` gives every
level a nullable FK per legal ancestor plus a one-parent CHECK, so the chain has a known maximum
depth — shelf, then rack via `coalesce(bin.rack_id, shelf.rack_id)`, then aisle, then zone — each
join carrying `org_id` as well.

The service then refuses a placement with a named code for each rule:

| Refusal                                                                                         | Why it is a refusal and not a warning                              |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Material requires ESD protection and the resolved zone is not `is_esd_protected` — **including when there is no zone at all** | unknown protection is not implicit protection                      |
| The material's storage temperature band is not contained by the zone's                          | the columns are the same precision on both sides so the comparison cannot round differently |
| The material's humidity ceiling is below the zone's                                              | same                                                               |
| `bins.allows_mixed_items = false` and a position for a different material already sits there     | the flag exists for exactly this                                   |
| The container's condition is not good                                                            | §4.7                                                               |

### 8.3 Bin capacity — deferred, and why the deferral is stated

Capacity lands in phase 3 with putaway tasks. When it does, occupancy is **computed under the bin's
row lock** as the sum of positions plus the sum of open putaway tasks targeting it — never a stored
`current_occupancy` counter, because a stored counter is precisely the double-count the spec warns
about ("the same placement must not be counted twice", "placements already moved must not stay
counted"). `racks.max_load_kg` and the bin dimensions stay **advisory** until material weight and
container dimensions exist; the document says so rather than implying an enforcement that is not
there.

### 8.4 Pick routing

`aisles.traversal_sequence` orders pick lists — `traversal_sequence NULLS LAST`, then rack, then
level, then bin code. It takes that value from the **same** placement projection rather than
re-walking the chain, for the reason in §8.2. Sparse 10/20/30 numbering means inserting an aisle
between two others needs no renumber. Nothing in posting touches it.

### 8.5 How a unit of measure lands on stock

1. `materials.base_uom_id` NOT NULL. Every quantity in the model is an integer in this unit.
2. `material_uoms` carries the approved transaction units and their rational factor to it (§4.3).
3. Conversion happens **once**, in the posting service, before any write; the factor used is
   snapshotted on the leg.
4. "Never sum Jar + Reel + Nos" is structurally impossible, because no quantity column anywhere is
   in anything other than the material's own base unit, and a packaging-category unit cannot be a
   base unit. Cross-material roll-ups group by unit and return an array (§9.3).
5. **The four existing unit vocabularies are not repointed here.** `inward_lines.unit`,
   `order_items.unit`, `invoice_items.unit` and the `unit_of_measure` pgEnum stay as they are — that
   is the UOM plan's own owed phase-2 migration, and bundling it into a stock plan makes both
   unreviewable. The posting service translates at the boundary instead, refusing a post whose
   document unit has no counterpart in the org's UOM master. The consequence worth stating plainly:
   **seeding each org's UOM master is a prerequisite of the phase that first posts stock.**

---

## 9. Terminology: on-hand, eligible, projected (D6)

### 9.1 There is no field named `available`

| Term                | What it is                                                                                          | Shape                                     |
| ------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **On hand**         | `quantity_base`. Physical, includes held, rejected, retained, expired, customer-owned                | one integer per unit                      |
| **Eligible**        | a derived expression, composed in exactly one repository function, for a **stated intent**           | one integer per unit, per intent          |
| **Projected**       | open supply — always dated and conditional, never merged into either of the above                    | `Array<{ expectedOn, qty, sourceRef }>`   |

On hand is displayed; it never authorises anything on its own. Eligible is
`quantity_base - reserved_base` restricted to `quality_state = 'accepted'`, `retention = false`,
`custodian_type = 'internal'`, owner matching the asking party, project matching or null, and the
lot's expiry beyond `materials.min_remaining_shelf_life_days`. It lives in one function so that the
list view and the posting check cannot compute it differently.

### 9.2 One figure per exclusion reason

Not one unexplained gap: `heldQty`, `rejectedQty`, `retainedQty`, `returnHoldQty`, `unverifiedQty`,
`expiredQty`, `wrongOwnerQty`, `wrongProjectQty`, `committedQty`, plus the custody figures
`inTransitQty` and `atPartnerUnconsumedQty`. That is what makes the spec's "usable stock, commitments
and excluded stock shown separately" answerable line by line, and it is the difference between a
screen that says "you have 250" and one that says why only 50 of it can be issued.

Consumed quantity comes from the **ledger**, not from a position, because consumed material has no
position left to sum.

### 9.3 A cross-material roll-up returns an array

`Array<{ uomCode, qty }>`, never a scalar. Within one material every quantity is already in its base
unit so a scalar is honest; across materials it is not, and "never sum Jar + Reel + Nos" has to be a
response **shape** rather than a warning in a comment. The response schema is where that becomes a
contract the frontend cannot route around.

---

## 10. Worked example

### 10.1 The 1,000-unit walkthrough (spec §6)

One receipt of 1,000 pieces, followed by disposition, issue, partial receipt at the line, partial
consumption and a return. Every row still accounts for 1,000.

| Step                                     | Stores physical | In transit (out) | At line, unconsumed | Return transit | Consumed (cumulative) | Total |
| ---------------------------------------- | --------------- | ---------------- | ------------------- | -------------- | --------------------- | ----- |
| 1. Receipt, all `unverified`              | 1,000           | 0                | 0                   | 0              | 0                     | 1,000 |
| 2. IQC: 880 accepted, 20 retained, 60 rejected, 40 hold | 1,000 | 0            | 0                   | 0              | 0                     | 1,000 |
| 3. Issue 800 to manufacturing             | 200             | 800              | 0                   | 0              | 0                     | 1,000 |
| 4. Line confirms receipt of 790           | 200             | 10               | 790                 | 0              | 0                     | 1,000 |
| 5. Line consumes 750                      | 200             | 10               | 40                  | 0              | 750                   | 1,000 |
| 6. Line returns 40                        | 200             | 10               | 0                   | 40             | 750                   | 1,000 |
| 7. Stores receives the return             | 240             | 10               | 0                   | 0              | 750                   | 1,000 |

Four things this table is designed to demonstrate:

- **Step 2 changes no total.** A quality decision redistributes across positions and creates
  nothing. Its five legs net to zero (§7.5).
- **Step 4's 10 is visible, not absorbed.** 800 dispatched against 790 confirmed leaves 10 in
  transit as an open custody difference for someone to resolve — it does not quietly vanish from
  either end.
- **Step 7's return lands in `return_hold`, not in eligible.** Returned material is physically in
  stores and is not issuable until a decision says so.
- **The final 240 decomposes** as 80 accepted-issuable + 20 retained + 60 rejected + 40 hold +
  40 return hold. Only the 80 is eligible. A model with one `stock` number can represent the 240
  and none of the reasons.

### 10.2 The Main MCU: four numbers, not one

A project needs 250 of a part. On hand is also 250, and the naive reading is that there is no
problem. Composition:

| Position                                            | Qty | Eligible? |
| --------------------------------------------------- | --- | --------- |
| `accepted`, unassigned, in date, uncommitted         | 50  | **yes**   |
| `unverified` (awaiting IQC)                          | 60  | no        |
| `hold`                                               | 40  | no        |
| `rejected`                                           | 30  | no        |
| `accepted`, `retention = true`                       | 20  | no        |
| `accepted` but past minimum remaining shelf life      | 25  | no        |
| `accepted`, `owner_type = 'customer'`, other project  | 25  | no        |
| **On hand**                                          | 250 | —         |

The four numbers a planner needs, each separate and each computed once:

| Number                   | Value | How                                                   |
| ------------------------ | ----- | ----------------------------------------------------- |
| **Ready now**            | 50    | eligible, for the intent "issue to this project"       |
| **Current shortage**     | 200   | demand 250 − ready now 50                              |
| **Safety-stock gap**     | 25    | the pool's safety level, evaluated **once per pool**   |
| **Projected shortage**   | 0     | 225 already on an open PO arriving before the need date |

Net replenishment need is 225 — the shortage plus the safety gap — and safety stock is **never added
into demand**, because doing so double-counts it across every demand that shares the pool. The
projected number is zero *and conditional*: it is zero only while that PO's expected date holds, and
an unknown ETA is shown as unknown rather than as a date.

---

## 11. Schema (DBML)

Every new child table denormalizes `org_id` and points a composite FK
`(parent_id, org_id) → parent(id, org_id)` at a redundant `unique (id, org_id)`, with **NO ACTION**
rather than `RESTRICT` — `src/db/schema/facilities.ts` records why: `RESTRICT` fires midway through
an org cascade delete. DBML cannot express a composite reference, so each one is stated in the
table's `Note` and will be written as `foreignKey({ columns, foreignColumns })` in Drizzle.

```dbml
// =====================================================================
//  XOR Enterprise — Global Inventory
//  Layer 1 masters (create no stock) / Layer 2 posted events / derived views
// =====================================================================

// ---------------------------------------------------------------------
//  Existing base (stubs) — none of these change except `bins`
// ---------------------------------------------------------------------

Table organizations { id uuid [pk] }
Table memberships   { id uuid [pk]
  Note: 'Every actor column below is ON DELETE SET NULL, so a departed member does not take the history with them.' }

Table uoms {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  code text
  category uom_category
  status uom_status
  Note: 'Existing per-org master. Reached through uom.service.resolveUsable(orgId, code), which already refuses an unknown or retired unit — the posting path calls it rather than re-checking. A stock quantity may never name a `packaging` category unit.'
}

Table plants     { id uuid [pk] org_id uuid }
Table warehouses { id uuid [pk] org_id uuid plant_id uuid [null] }
Table zones {
  id uuid [pk]
  warehouse_id uuid [ref: > warehouses.id]
  is_esd_protected boolean
  min_temperature_c "numeric(5,2)" [null]
  max_temperature_c "numeric(5,2)" [null]
  max_relative_humidity_percent "numeric(5,2)" [null]
  Note: 'Existing. The environment is a property of the AREA, and putaway reads it through the bin ancestor chain — this is the only enforcement of an ESD or temperature rule.'
}
Table aisles   { id uuid [pk] warehouse_id uuid zone_id uuid [null] traversal_sequence integer [null] }
Table racks    { id uuid [pk] warehouse_id uuid max_load_kg "numeric(10,2)" [null] }
Table shelves  { id uuid [pk] warehouse_id uuid max_load_kg "numeric(10,2)" [null] }

Table bins {
  id uuid [pk]
  org_id uuid
  warehouse_id uuid [ref: > warehouses.id]
  zone_id uuid [null]
  shelf_id uuid [null]
  bin_code text
  allows_mixed_items boolean
  status storage_location_status
  is_system_default boolean [default: false, note: 'NEW. Set on the bins created with a warehouse, so a stockroom with no shelving can still receive — the consequence doc 32 §4.4 attached to "stock names a bin". Partial unique per (warehouse_id, purpose) where true.']
  purpose bin_purpose [null, note: 'NEW, nullable. A putaway ROUTING HINT and never an eligibility input: a bin named Quarantine is not a quality decision. Eligibility reads stock_positions.quality_state, nowhere else. This is the narrow answer to doc 32 §4.5 — it does not introduce the zone function vocabulary that section left open.']
  Note: 'Existing, gains two columns. uq_bins_id_org finally acquires a referring FK: stock_positions.bin_id.'
}

Table components { id uuid [pk] mpn text manufacturer text
  Note: 'Global source-confirmed MPN catalog, no org_id. The link from materials stays NULLABLE.' }
Table projects   { id uuid [pk] org_id uuid type project_type }
Table grn_lines  { id uuid [pk] org_id uuid lot_number text expiry_date date
  Note: 'One row per PHYSICAL PACKAGE. It is the source of a lots row and of a receipt posting; it gains no columns — the location debt grn.ts records is discharged by stock_movements.bin_id, not by a column here.' }
Table iqc_tasks  { id uuid [pk] org_id uuid quality_hold boolean passed_qty integer
  Note: 'Its release stops crediting stock in place and instead builds a receipt command for the one posting path.' }
Table org_code_sequences { org_id uuid kind org_code_kind prefix text next_value bigint
  Note: 'Existing allocator, already serving plants..bins. Gains kinds: material (MAT-), item_group (IGP-), container (CNT-). allocateOrgCode(tx, orgId, kind) takes the TRANSACTION, so a rollback releases the number.' }

// ---------------------------------------------------------------------
//  DROPPED once callers are repointed (phase 2)
// ---------------------------------------------------------------------
//  inventory_items, inventory_item_packagings, inventory_item_events,
//  inventory_part_number_sequences.
//  The clean-slate decision is what allows a drop rather than a backfill,
//  and it is what finally removes uq_inventory_packagings_item_packaging —
//  the constraint that made multi-bin, multi-lot, multi-owner stock
//  structurally impossible.

// =====================================================================
//  LAYER 1 — masters. Saving one creates no stock.
// =====================================================================

Table item_groups {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  parent_group_id uuid [null, ref: > item_groups.id]
  group_code text
  group_code_key text
  name text
  default_base_uom_id uuid [null, ref: > uoms.id]
  default_tracking_method material_tracking_method [null]
  default_inspection_required boolean [null]
  status material_status
  created_by_membership_id uuid [null, ref: > memberships.id]
  created_at timestamptz
  updated_at timestamptz
  Note: 'Hierarchy plus DEFAULTS a new material inherits at creation — copied, not referenced, so retyping a group does not silently change what a material already is. A group is not a substitute list. unique (org_id, group_code_key), unique (id, org_id); composite FK (parent_group_id, org_id).'
}

Table materials {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  material_code text
  material_code_key text
  name text [not null, note: 'The change that matters: identity no longer requires an MPN, so a PCB, enclosure, consumable, sub-assembly or service item can finally be a row.']
  mpn text [null]
  mpn_key text [null, note: 'Nullable, with a PARTIAL unique index WHERE mpn_key IS NOT NULL — the replacement for uq_inventory_items_org_mpn, which was NOT NULL and therefore excluded every non-component.']
  manufacturer text [null]
  component_id uuid [null, ref: > components.id]
  item_group_id uuid [null, ref: > item_groups.id]
  base_uom_id uuid [not null, ref: > uoms.id, note: 'The unit EVERY quantity of this material is stored in. Composite FK (base_uom_id, org_id). A service rule refuses a `packaging` category unit here: two reels of 5,000 is 10000 pcs with packaging reel, never 2 reel.']
  stock_bearing boolean [default: true, note: 'False for service and template items — the posting path refuses any command naming one.']
  is_template boolean [default: false]
  template_material_id uuid [null, ref: > materials.id, note: 'The concrete variant points at its template. CHECK NOT (is_template AND stock_bearing): a template holds no stock and is never transacted.']
  tracking_method material_tracking_method [default: 'none']
  shelf_life_applicable boolean [default: false]
  shelf_life_days integer [null]
  min_remaining_shelf_life_days integer [null, note: 'What FEFO and eligibility test against — "earliest expiry among ELIGIBLE", not earliest expiry.']
  is_esd_sensitive boolean [default: false]
  msl text [null]
  min_storage_temperature_c "numeric(5,2)" [null]
  max_storage_temperature_c "numeric(5,2)" [null]
  inspection_required boolean [default: true]
  default_bin_id uuid [null, ref: > bins.id]
  status material_status
  created_by_membership_id uuid [null, ref: > memberships.id]
  created_at timestamptz
  updated_at timestamptz
  Note: 'The org canonical item. material_code is server-allocated from org_code_sequences kind `material` inside the inserting transaction, never supplied — the same reason internal_part_number was: an arriving part nobody listed must still get a row instead of failing the delivery. tracking_method is LOCKED once any stock_movement names this material, including at zero current balance (spec §3.9 identity lock), and the question asked is EXISTS(movement) and never quantity_base > 0. unique (org_id, material_code_key), unique (id, org_id), trigram GIN on name/mpn/material_code for the list search.'
}

Table material_uoms {
  id uuid [pk]
  org_id uuid
  material_id uuid [ref: > materials.id]
  uom_id uuid [ref: > uoms.id]
  factor_numerator bigint [not null]
  factor_denominator bigint [not null, default: 1]
  is_purchase_default boolean [default: false]
  is_sales_default boolean [default: false]
  status material_status
  created_at timestamptz
  updated_at timestamptz
  Note: 'The approved transaction units for THIS material and their conversion to its base unit. The sharpest point in the spec: a global unit definition establishes no packaging conversion, because a reel of item A is 1,000 pcs and of item B 5,000 — so the factor belongs here and nowhere else. A rational pair, not a float, so 1 dozen = 12/1 and 1 box of 3 dozen = 36/1 stay exact; a conversion that does not land on a whole base quantity is REFUSED at posting rather than rounded. The base unit itself is implicit at 1/1 and is not stored. A corrected factor is a NEW row with the old one disabled, so the unique index is partial over status = active. CHECK both > 0; composite FKs on (material_id, org_id) and (uom_id, org_id).'
}

Table material_packagings {
  id uuid [pk]
  org_id uuid
  material_id uuid [ref: > materials.id]
  packaging component_packaging
  supplier_part_number text [null]
  moq integer [null]
  lead_time_days integer [null]
  currency "char(3)"
  price_breaks jsonb
  created_at timestamptz
  updated_at timestamptz
  Note: 'Everything inventory_item_packagings held EXCEPT the quantity — the commercial facts the vendor-face availability search and the price ladder depend on. Quantity moving out is what lets component_packaging stop being half of a stock key and go back to describing an orderable form. unique (material_id, packaging) is still correct HERE, because a second row would be two conflicting prices rather than two piles.'
}

Table party_materials {
  id uuid [pk]
  org_id uuid
  material_id uuid [ref: > materials.id]
  party_role party_item_role
  party_org_id uuid [null, ref: > organizations.id]
  party_name text [null, note: 'For a party that is not a registered org; exactly one of party_org_id / party_name, by CHECK.']
  party_item_code text
  party_item_code_key text
  party_revision text [null]
  uom_id uuid [null, ref: > uoms.id]
  effective_from date [null]
  effective_to date [null]
  Note: 'What the supplier or customer calls our item, with its own revision, unit and effective dates. A LOOKUP ONLY — resolving a party code can never create a second balance, which is why this table has no quantity column at all. It is where inward_lines.cpn and material_packagings.supplier_part_number stop being loose per-document strings.'
}

Table containers {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  container_code text
  container_code_key text
  container_type container_type
  name text [null]
  current_bin_id uuid [null, ref: > bins.id, note: 'ONE current location, nullable for in-transit or unknown. This is why a container is NOT a sixth level of the storage grid: a grid level cannot move, and a tray is in a bin today and on the SMT line tomorrow.']
  capacity_quantity bigint [null]
  capacity_uom_id uuid [null, ref: > uoms.id, note: 'A capacity without a unit is not a number. NULL capacity means UNKNOWN and never unlimited: a putaway that would need to check it is refused unless the caller passes an explicit override with a reason, which the movement records.']
  allowed_item_group_id uuid [null, ref: > item_groups.id]
  allowed_owner_type stock_owner_type [null]
  allowed_quality_state stock_quality_state [null]
  is_esd_protected boolean [default: false]
  min_temperature_c "numeric(5,2)" [null]
  max_temperature_c "numeric(5,2)" [null]
  max_relative_humidity_percent "numeric(5,2)" [null]
  condition container_condition [default: 'good', note: 'Carries exactly one rule: a damaged container blocks NEW placements and raises an exception, and is NOT a quality rejection of its contents. It never touches a position quality_state.']
  status container_status
  created_by_membership_id uuid [null, ref: > memberships.id]
  created_at timestamptz
  updated_at timestamptz
  Note: 'Trays, reels, totes, pallets — a movable carrier with its own identity, answering doc 32 §5. It holds NO STOCK COLUMNS AT ALL, and that is the design: "contents are read-only on the save path" is then structurally true rather than a UI convention, because there is no column to write contents into. Contents are stock_positions rows naming container_id; an attempted contents change in the request body is refused by a .strict() schema PLUS an explicit refinement with its own code, because .strict() alone strips or reports a generic unrecognized key. Relocating an OCCUPIED container is refused on PATCH and must be posted as a container_move transaction, one leg pair per position. A new container starts empty by construction, and there is no DELETE route.'
}

Table lots {
  id uuid [pk]
  org_id uuid
  material_id uuid [ref: > materials.id]
  lot_code text
  lot_code_key text
  supplier_lot_code text [null]
  manufacturing_date date [null]
  expiry_date date [null]
  date_code text [null]
  country_of_origin "char(2)" [null]
  source_grn_line_id uuid [null, ref: > grn_lines.id]
  created_at timestamptz
  Note: 'Batch identity per (material, lot). What FEFO sorts on and what a recall groups by — grn_lines carries the lot as a repeated COLUMN across three reels of one lot, and this is the row those copies finally resolve to. unique (org_id, material_id, lot_code_key).'
}

Table serials {
  id uuid [pk]
  org_id uuid
  material_id uuid [ref: > materials.id]
  lot_id uuid [null, ref: > lots.id]
  serial_no text
  serial_no_key text
  current_position_id uuid [null, ref: > stock_positions.id]
  status material_status
  created_at timestamptz
  Note: 'One row per serialised unit, only for materials whose tracking_method is `serial`. unique (org_id, material_id, serial_no_key). A serialised position always has quantity_base = 1, asserted by the posting path and by a CHECK on stock_positions.'
}

// =====================================================================
//  LAYER 2 — posted events. Only these change quantity, custody,
//  commitment or eligibility.
// =====================================================================

Table stock_positions {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  material_id uuid [not null, ref: > materials.id]
  bin_id uuid [not null, ref: > bins.id, note: 'NOT NULL is doc 32 §4.4 signed off: a quantity names a BIN, never a zone or a rack, so nothing can be booked to "somewhere in the building". Composite FK (bin_id, org_id) against uq_bins_id_org — the target that has waited since the grid shipped.']
  container_id uuid [null, ref: > containers.id]
  lot_id uuid [null, ref: > lots.id]
  serial_id uuid [null, ref: > serials.id]
  owner_type stock_owner_type [not null]
  owner_org_id uuid [null, ref: > organizations.id, note: "CHECK (owner_type = 'own') = (owner_org_id IS NULL). Free-issue material finally has somewhere to live: owner_type = 'customer' with the receipt's project. Every sell-side read filters owner_type = 'own', so the invariant that an org cannot quote parts it does not own has a COLUMN to read instead of depending on the material being absent."]
  custodian_type stock_custodian_type [not null]
  custodian_org_id uuid [null, ref: > organizations.id]
  custodian_membership_id uuid [null, ref: > memberships.id]
  project_id uuid [null, ref: > projects.id, note: 'Earmarked BY IDENTITY (free issue sent in against a project), which is a different thing from a reservation. Both exist; neither implies the other. NULL is the unassigned global pool.']
  quality_state stock_quality_state [not null]
  retention boolean [not null, default: false, note: 'Accepted 100 with 5 retained is TWO positions — 95 accepted/false and 5 accepted/true — not one number with a subtraction. That is what stops the double deduction spec §3.9 calls out. It is a separate column and not a seventh quality_state because a retained sample IS accepted; collapsing them would destroy the accept decision.']
  quantity_base bigint [not null, default: 0, note: 'On hand, in the material base UOM, INCLUDING anything held. CHECK (quantity_base >= 0) — the negative-stock floor today\'s `stock integer` does not have at any level.']
  reserved_base bigint [not null, default: 0, note: 'The materialised sum of open reservations, maintained in the SAME transaction under this row\'s lock, so eligibility stays a single-table read. CHECK (reserved_base BETWEEN 0 AND quantity_base) is what stops two clients reserving the same last 100 even if a service check raced.']
  first_received_at timestamptz [null]
  last_movement_at timestamptz [null]
  Note: 'One row per distinct position identity, and the identity IS the spec dimension list. THERE IS NO COLUMN NAMED `available`: on hand is quantity_base, eligible is a derived expression composed in exactly one repository function (quantity_base - reserved_base, restricted to quality_state = accepted, retention = false, custodian_type = internal, owner matching the asking party, project matching or null, and the lot expiry beyond materials.min_remaining_shelf_life_days), and projected supply is a third dated conditional number that never merges into either. UNIQUE NULLS NOT DISTINCT across (org_id, material_id, bin_id, container_id, lot_id, serial_id, owner_type, owner_org_id, custodian_type, custodian_org_id, project_id, quality_state, retention): five of those are nullable, and under the Postgres default every NULL is distinct, so two rows for the same lot-less unassigned pile would both insert and the balance would silently split. The server is Postgres 18 and permission_groups_key_portal_org_uq already uses .nullsNotDistinct() for the same reason. It must be a real named CONSTRAINT rather than a COALESCE-sentinel index, because the posting upsert needs it as an ON CONFLICT target.'
}

Table stock_transaction_number_sequences {
  org_id uuid [pk, ref: > organizations.id]
  next_value bigint [default: 0]
  prefix text [default: 'STX-']
  updated_at timestamptz
  Note: 'Per-org, gap-free, bumped inside the posting transaction — the grn_number_sequences idiom. Numbered per ORG and not globally, because a movement is not a document the platform issues.'
}

Table stock_transactions {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  transaction_no text
  transaction_no_key text
  kind stock_transaction_kind
  status stock_transaction_status [default: 'posted', note: "There is no `draft`: an unposted intention is a row on its SOURCE document (an opening-stock batch, a handover), never a half-real ledger entry. `reversed` means a reversal transaction points at this one."]
  source_type text [null]
  source_id uuid [null]
  source_line_id uuid [null, note: 'The stable source reference spec §7 requires — grn_line, iqc_task, reservation, ncr, count sheet. Kept as (type, id) rather than one nullable FK per source so a new source is not a migration; indexed on (org_id, source_type, source_id).']
  reverses_transaction_id uuid [null, ref: > stock_transactions.id, note: "What replaces grn.repository.cancel()'s scan of details->>'grnId'. A reversal is a real, indexed link and a new posted event — never a silent delete or a status reset. unique (org_id, reverses_transaction_id) makes a DOUBLE reversal a database error instead of something a status predicate in an UPDATE's WHERE has to catch, and it is also why partial reversal is not supported: half a reversal has no stable identity to be unique on."]
  idempotency_key text [not null, note: 'unique (org_id, idempotency_key). Derived from the caller-supplied event id, NOT from (material, quantity): a retried HTTP request reuses the id and gets the first transaction back, while two genuinely separate receipts of the same GRN line carry two different ids and both post. payments.idempotency_key is the in-repo precedent.']
  posted_by_membership_id uuid [null, ref: > memberships.id]
  posted_at timestamptz
  note text [null]
  Note: 'The posted business event — what a command returns a reference to. One authoritative posting path writes these, whether the caller is a Global screen, a Project screen, a scanner or the IQC release.'
}

Table stock_movements {
  id uuid [pk]
  org_id uuid
  transaction_id uuid [ref: > stock_transactions.id]
  position_id uuid [ref: > stock_positions.id, note: 'The position this leg hit, so the ledger can be replayed to prove the balance — the reconciliation the spec §4.7 audit screen asks for.']
  material_id uuid [ref: > materials.id]
  bin_id uuid [ref: > bins.id]
  container_id uuid [null]
  lot_id uuid [null]
  serial_id uuid [null]
  owner_type stock_owner_type
  owner_org_id uuid [null]
  custodian_type stock_custodian_type
  custodian_org_id uuid [null]
  project_id uuid [null]
  quality_state stock_quality_state
  retention boolean
  quantity_base bigint [not null, note: 'SIGNED. A transfer is two legs (-from, +to) in one transaction; kinds declare whether their legs must sum to zero — transfer, putaway, handover and container_move must, while opening_stock, receipt, consumption, adjustment and count_adjustment legitimately create or destroy quantity. The declaration lives in STOCK_TRANSACTION_LEG_RULES next to the enum, so a new kind cannot be added with no rule. That is the spec §6 invariant made checkable.']
  balance_after bigint [not null, note: "The position's quantity_base once this leg applied, written under that position's lock. Reconciliation becomes a single-row comparison instead of a replay, and the §6 custody table can be reproduced as at any instant. Only trustworthy because every writer holds the lock — which is what the single posting path buys."]
  entered_quantity bigint [null]
  entered_uom_id uuid [null, ref: > uoms.id]
  conversion_numerator bigint [null]
  conversion_denominator bigint [null, note: 'What the human actually typed and the factor used, present or absent as a set. Spec §7 requires a posted transaction to retain quantity, UOM *and* conversion — a factor corrected next year must not rewrite what was posted today.']
  created_at timestamptz
  Note: 'The append-only ledger, and the row grn.ts asked for: "one that names the package, the shelf record and the quantity moved… the only honest record of WHEN stock moved." Append-only in the strong sense: no updated_at, and the repository exposes no update and no delete. It carries the full position identity rather than only position_id, so history survives a position row that later reaches zero and is pruned. Indexes: (org_id, material_id, created_at), (transaction_id), (org_id, bin_id), (lot_id).'
}

Table stock_reservations {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  material_id uuid [ref: > materials.id]
  position_id uuid [null, ref: > stock_positions.id, note: 'A HARD reservation names a position; a soft one names only the material and its scope. Both are open commitments and both reduce eligibility — the difference is whether a specific pile is already promised.']
  project_id uuid [null, ref: > projects.id]
  bom_line_item_id uuid [null]
  work_order_id uuid [null, note: 'No FK and no work_orders table: the spec reserves demand to a WO, but that entity does not exist here yet. Kept as a separate field per the spec\'s "keep project, BOM and WO ids separate", so the FK is added rather than the column when Factory Operations owns it.']
  demand_ref_type text [null]
  demand_ref_id uuid [null]
  bom_revision text [null]
  quantity_base bigint [not null]
  consumed_base bigint [not null, default: 0]
  status stock_reservation_status
  approval_scope text [null]
  expires_at timestamptz [null]
  created_by_membership_id uuid [null, ref: > memberships.id]
  created_at timestamptz
  updated_at timestamptz
  Note: 'The demand/reservation record of spec §7. Written together with the position\'s reserved_base under that position\'s FOR UPDATE lock, which is what stops two demands over-reserving one pool. CHECK (consumed_base BETWEEN 0 AND quantity_base); consumption is capped at what was actually RECEIVED, never at what was dispatched.'
}

Table opening_stock_batches {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  batch_no text
  status opening_stock_batch_status
  validated_at timestamptz [null]
  approved_by_membership_id uuid [null, ref: > memberships.id]
  approved_at timestamptz [null]
  posted_transaction_id uuid [null, ref: > stock_transactions.id]
  created_by_membership_id uuid [null, ref: > memberships.id]
  Note: 'draft/import -> validate -> approve -> POST. Only the post writes movements, which is the whole point of spec §4.1 and the cleanest possible demonstration that a master creates no stock.'
}

Table opening_stock_lines {
  id uuid [pk]
  org_id uuid
  batch_id uuid [ref: > opening_stock_batches.id]
  material_id uuid [ref: > materials.id]
  bin_id uuid [ref: > bins.id]
  container_id uuid [null]
  lot_code text [null]
  serial_no text [null]
  owner_type stock_owner_type
  owner_org_id uuid [null]
  project_id uuid [null]
  quality_state stock_quality_state
  retention boolean [default: false]
  entered_quantity bigint
  entered_uom_id uuid [ref: > uoms.id]
  validation_errors jsonb [null, note: 'Why a line cannot post — unknown material, a unit with no conversion to base, a conversion that is not a whole base quantity, a disabled bin, an ESD-incompatible destination. Held on the line so a 4,000-row import reports every problem at once instead of failing on the first.']
  Note: 'Composite FK (batch_id, org_id). A line is a request; the movement it becomes is the fact.'
}
```

### 11.1 What changes on existing tables

| Table                | Change                                                                                                    | Why it cannot wait                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `bins`               | `+ is_system_default boolean`, `+ purpose bin_purpose NULL`, `+` partial unique per `(warehouse_id, purpose)` | D4's consequence: a warehouse must be able to receive with no shelving     |
| `org_code_sequences` | `+` kinds `material` (`MAT-`), `item_group` (`IGP-`), `container` (`CNT-`)                                  | codes are allocated in the inserting transaction, so the kind must exist   |
| `iqc_tasks`          | no columns; the release is rewired, and its status UPDATE gains `ne(status, 'approved')`                    | closes the live double-post window in §1.3                                |
| `grns`               | no columns; `cancel` is rewritten onto reversal                                                            | the jsonb replay is wrong for any manually corrected balance              |
| `grn_lines`          | **no columns at all**                                                                                      | the location debt `grn.ts` records is discharged by `stock_movements.bin_id` |
| `inventory_*`        | dropped, all four                                                                                          | D1 + D2                                                                    |

### 11.2 Enums

All values are added to `src/shared/constants/constants.ts` first and the pgEnum built from that
constant, so the database enum and the Zod schema cannot drift.

| pgEnum                     | Values                                                                                                                                                                                                | The rule it carries                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `material_status`          | `active`, `disabled`                                                                                                                                                                                  | retirement, never deletion; a disabled material still resolves in history                              |
| `material_tracking_method` | `none`, `batch`, `serial`                                                                                                                                                                             | locked once history exists, at any balance including zero                                              |
| `container_type`           | `tray`, `reel`, `tote`, `pallet`, `bag`, `box`, `magazine`                                                                                                                                             | distinct from `component_packaging`, which describes an orderable form, not a carrier with an ID       |
| `container_condition`      | `good`, `damaged`, `quarantined`, `cleaning_required`                                                                                                                                                  | a damaged container blocks placements and is not a quality rejection of contents                        |
| `container_status`         | `active`, `disabled`                                                                                                                                                                                  |                                                                                                        |
| `bin_purpose`              | `general`, `receiving`, `quarantine`, `wip`, `finished_goods`, `dispatch`, `scrap`, `retention`                                                                                                        | a routing hint only; never read by eligibility                                                         |
| `stock_owner_type`         | `own`, `customer`, `supplier`                                                                                                                                                                         | whose material it is — the sell-side filter                                                            |
| `stock_custodian_type`     | `internal`, `partner`, `in_transit`                                                                                                                                                                   | who holds it; a partner is custodian, not owner                                                        |
| `stock_quality_state`      | `unverified`, `accepted`, `hold`, `rejected`, `rework`, `scrap`, `return_hold`                                                                                                                         | the only eligibility input; `return_hold` exists because returns land there and not in eligible        |
| `stock_transaction_kind`   | `opening_stock`, `receipt`, `putaway`, `transfer`, `issue`, `handover_dispatch`, `handover_receipt`, `return`, `consumption`, `adjustment`, `quality_disposition`, `container_move`, `count_adjustment`, `reversal` | each kind declares whether its legs must sum to zero                                                   |
| `stock_transaction_status` | `posted`, `reversed`                                                                                                                                                                                  | there is no `draft` in the ledger                                                                      |
| `stock_reservation_status` | `open`, `partially_consumed`, `consumed`, `released`, `expired`                                                                                                                                        |                                                                                                        |
| `party_item_role`          | `customer`, `supplier`                                                                                                                                                                                |                                                                                                        |
| `opening_stock_batch_status` | `draft`, `validated`, `approved`, `posted`, `cancelled`                                                                                                                                             | only the post writes movements                                                                         |

---

## 12. Feature layout and build order

### 12.1 Phases, against the spec's §9 dependency order

Each phase is a shippable vertical slice with its own generated migration, endpoints,
`<feature>.docs.ts` registration and acceptance demonstration. The newest migration on disk is
`0105_add-note-to-plants-and-warehouses.sql`, so this work starts at **0106** and each phase
generates exactly one — `npm run db:generate -- --name <descriptive-name>`, with `*.sql`,
`meta/<n>_snapshot.json` and `_journal.json` committed in the same commit.

**Phase 1 — shared identity (§9.1).** `0106`. `materials`, `item_groups`, `material_uoms`,
`party_materials`, `material_packagings`, `containers`, plus the lot/serial *configuration* on the
material. Masters only.
_Proves:_ creating an item, a warehouse and a tray creates no stock; the same material serves two
authorised projects from one identity; a tracking-method change is refused where history exists.
**Not in phase 1: any quantity at all.**

**Phase 2 — position and movement contract (§9.2).** `0107`. `lots`, `serials`, `stock_positions`,
`stock_transaction_number_sequences`, `stock_transactions`, `stock_movements`, the posting service,
opening stock (draft → validate → approve → post), warehouse system bins, putaway with its refusals,
reconciliation. The IQC release is rewritten onto the posting path, GRN cancel becomes a real
reversal, and the four `inventory_*` tables are dropped.
_Proves:_ the §10.1 walkthrough; a protected tracking change refused at zero balance; a tray contents
change refused through the save path; a retry and two simultaneous submits producing one
transaction.

Callers to repoint before the drop, each to be named with its line in the implementing PR: both
posting functions in `src/features/iqc/iqc.repository.ts`, `cancel` in
`src/features/grn/grn.repository.ts`, the whole of `src/features/inventory/` (§12.4), and the
sell-side availability read over `idx_inventory_packagings_in_stock`.

One sequencing rule: `PATCH …/packagings { stock }` stays writable through phase 1 and dies **in the
same release that ships opening stock and adjustments**. Removing the only way to correct a balance
before a lawful replacement exists would leave the store with no legal move, and "no stock-edit
shortcuts" is a phase-2 obligation in the spec's own ordering — honouring it a phase early buys
nothing and costs the store its only remedy.

**Phase 3 — commitment and handover (§9.3).** `0108`. `stock_reservations`, store → manufacturing
handover (dispatch → in transit → receiver confirms), returns into `return_hold`, consumption capped
at what was received, pick tasks and putaway tasks, bin capacity.
_Proves:_ a reservation against a held, expired, customer-owned or wrong-project position is refused
rather than merely hidden; two demands competing for one pool without duplicated attribution; one
quantity effect from either entry point; 800 dispatched against 790 received leaving a visible 10.

**Phase 4 — planning and risk (§9.4).** `0109`. Demand and coverage, shortages, reorder rules
versioned per material and site, ageing, expiry and FEFO among **eligible** only, control tower.
_Proves:_ §10.2's four numbers; an unknown ETA shown as unknown; acknowledging a hold releasing
nothing.

**Phase 5 — audit, counts, remaining integrations (§9.5).** `0110`. Application-rule verification as
distinct from physical cycle counts (which post traceable `count_adjustment` transactions), external
work custody, mobile scanning reusing the identical handlers, the finance hand-off as references only
and never a re-posting, and the combined UAT over all 13 demonstrations.

**Deliberately not built, and why:** valuation and costing (Part 1 does not ask, and the repo holds
only sell-price ladders); work orders (no such entity — demand stays projects plus BOM lines until
one lands); item attributes and variants beyond the template link; a generic "Global Inventory Work
Package" layer, which the spec explicitly prohibits. The Box Build planning entity stays in Factory
Operations, and Pricing, IQC, Supplier Performance, Mobile Scanning and the finance export are not
removed to simplify a menu.

### 12.2 The 13 acceptance demonstrations → phase

| #   | Demonstration                                                             | Phase |
| --- | ------------------------------------------------------------------------- | ----- |
| 1   | Create an item, a warehouse and a tray — no stock appears                 | 1     |
| 2   | One shared identity serves two authorised projects                        | 1     |
| 3   | Protected tracking change refused where history exists, even at zero      | 1 → 2 |
| 4   | Opening stock posts only on approval                                      | 2     |
| 5   | Attempted tray contents change through the save path is rejected          | 2     |
| 6   | Two putaway tasks to an incompatible destination refused with a reason    | 2 → 3 |
| 7   | Retry and simultaneous submit yield one event and authoritative quantities | 2     |
| 8   | Reverse from either entry point; history preserved                        | 2     |
| 9   | The 1,000-unit custody walkthrough balances at every step                 | 3     |
| 10  | 800 dispatched, 790 received — the 10 is visible                          | 3     |
| 11  | Reservation refused against held / expired / wrong-owner / wrong-project  | 3     |
| 12  | Two demands compete for one pool without duplicated attribution          | 3     |
| 13  | The Main MCU's four numbers; acknowledging a hold releases nothing        | 4     |

### 12.3 File layout

New features follow the house module shape (`*.routes.ts`, `*.controller.ts`, `*.service.ts`,
`*.repository.ts`, `*.schema.ts`, `*.types.ts`, `*.dto.ts`, `*.docs.ts`, `index.ts`):

- `src/db/schema/materials.ts`, `src/db/schema/containers.ts`, `src/db/schema/stock.ts` — and the
  barrel export in `src/db/schema/index.ts`, which is `export *`, so omitting it is a silent no-op.
- `src/features/materials/`, `src/features/containers/`, `src/features/stock/`. The stock feature
  splits further: `stock.posting.ts` (the one write path), `stock.availability.ts` (the eligibility
  vocabulary, §9), `stock.placement.repository.ts` (the single placement-context reader, §8.2),
  `opening-stock.service.ts`.
- `src/shared/constants/constants.ts` for every enum value and `STOCK_TRANSACTION_LEG_RULES`;
  `src/db/schema/enums.ts` builds the pgEnums from those constants.
- `src/docs/openapi.ts` — one `register*Docs` per feature, wired once.
- `src/features/facilities/` — system bins created inside the warehouse-creation transaction.
- `src/features/uom/uom.service.ts` — a base-unit resolver wrapping the existing `resolveUsable`
  with the category refusal, exported through the feature's `index.ts`.

### 12.4 Disposition of the eight existing `/inventory` endpoints

"Retire the old" is the decision, but retiring is not deleting on a Tuesday — the vendor-quoting UI
calls some of these.

| Endpoint                                     | Fate                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `POST /inventory/items`                      | superseded by `POST /materials`; kept briefly as a deprecated shim so the quoting UI does not break mid-phase             |
| `GET /inventory/items`, `GET .../:id`        | repointed at `materials`; the `stock` field becomes a **computed** on-hand figure from positions and stops being editable |
| `PATCH /inventory/items/:id`                 | identity and description only; a `location` in the body is **rejected** — location is now a bin on a position             |
| `GET /inventory/items/:id/events`            | relabelled in Swagger as the **legacy** history, beside the new position ledger; nothing writes it after phase 2          |
| `POST .../packagings`                        | survives as a price/form route on `material_packagings`                                                                  |
| `PATCH .../packagings/:id`                   | **loses `stock`**, with an error naming the adjustment endpoint that replaced it. `moq`, `leadTimeDays`, `currency` and `priceBreaks` all stay. This is the single most important endpoint change in the plan — it is "no stock-edit shortcuts" becoming real |
| `DELETE .../packagings/:id`                  | refused while any position exists for the material                                                                       |

### 12.5 Two things the implementation must not get wrong

- **Permissions.** Every new org-scoped route needs a key in the catalogue, or
  `validate-route-permissions.ts` reports it. Worth knowing before adding stock permissions next to
  unprotected location masters: `facilities`, `storage`, `uom`, `ncr` and `capa` routes carry
  `authenticate, loadMembership` and **no** `checkPermission` today, with no keys in the catalogue —
  so the validator would report `found 0` for each. See question 1 in §13.
- **There is no general `audit_log` table in this repository** — only `iqc_audit_logs`. For stock the
  ledger *is* the audited record of quantity and custody, so CLAUDE.md §13's audit-row obligation is
  discharged by `stock_movements` in the same transaction rather than by a second write. What that
  leaves uncovered is *master* edits. See question 4 in §13.

---

## 13. Open items

Each of these is recorded rather than decided, because deciding it here would either contradict a
standing instruction or invent a plant policy.

1. **Permissions on the new routes.** They need keys, but the standing instruction is not to add
   permissions or run `sync:permissions`. The options are to ship ungated exactly as `facilities`,
   `storage` and `uom` already did, or to make permission keys an explicit part of phase 1. Related:
   whether those three existing features' ungated posture is deliberate or an oversight.

2. **Work orders.** The spec reserves demand to a work order; no such entity exists. Phase 3
   reserves against projects plus BOM lines, with `work_order_id` present as an FK-less column. This
   is a temporary shape the plant should confirm.

3. **Which material classes are batch, serial, expiry or MSL controlled**, the retention quantity and
   duration, and the authorised sample-release path — the spec's own §11 list. A plant decision that
   cannot be invented here.

4. **Whether master edits need a general `audit_log`.** For stock the ledger discharges the
   obligation completely. A tracking-method change, a retired container or a corrected UOM factor are
   evidenced only by structured logs under this plan. Either that is accepted, or a general audit
   table joins phase 1 — a cost either way, so it is a decision rather than an assumption.

5. **Whether the stock and container routes mount on the vendor tree as well as the customer tree.**
   Inventory, facilities, storage and uom all mount on both today. A vendor arguably has stock; a
   vendor arguably should not see project reservations.

6. **Retention release policy.** Who may move a `retention = true` position back to `false`, and
   whether that needs a permission distinct from quality disposition.

7. **Unknown bin and container capacity.** This plan refuses a putaway that would need to check an
   unmeasured capacity unless the caller overrides with a recorded reason, because the spec says
   unknown is not implicitly unlimited. Refusing outright would block a store whose bins are not yet
   measured; warning only is weaker than the spec's wording. The override is the compromise and it
   should be confirmed.

8. **Noticed while reading, deliberately left alone.**
   `docs/32-locations-plant-to-bin-hierarchy.md` §3 describes nested warehouses — a parent warehouse
   FK, a no-self-parent check, `restrict` on delete — that the shipped `src/db/schema/facilities.ts`
   does not have; warehouses there are flat under a plant. This document describes what the schema
   actually is and does not carry that prose forward. Correcting doc 32 itself is out of scope here;
   it is flagged so the discrepancy is a known one rather than something the next reader inherits as
   fact.

9. **Retiring the rest of doc 32's open ends.** §4.4 (stock names a bin) is answered by D4, §4.5
   (functional vocabulary) narrowly by `bins.purpose`, §5 (handling units) by `containers`, and §6
   (`inventory_items.location`) by D2. Those sections should gain a one-line cross-reference to this
   document when someone next touches them.
