# XOR for Enterprise — Component Sourcing Data Layer

PostgreSQL. This is a **feature layer** built on top of the base schema (see
`db_schema.md`) — it does **not** modify any of the ten base tables. It covers how a
project's BOM lines get enriched with real component data and pricing from the four
vendor APIs (Mouser, DigiKey, LCSC, Arrow), how manually/vendor-supplied prices sit
alongside that, and how the "best price" for each line is selected and served.

It builds on the existing `cs_projects` and `bom_files` tables (BOM bytes live in S3;
`bom_files.extracted_bom` / `updated_bom` hold the parsed BOM as jsonb).

> **Not to be confused with the external components catalog.** There is a separate,
> read-only Postgres (the jlcparts dataset, ~7M rows on EC2) reached through
> `ComponentsDb` and used only for the free MPN lookup. The tables here live in the
> **main app DB** and hold *our own* enriched data. They are distinct systems.

The layer is organized in two tiers:

1. **Global catalog** — canonical component data + API pricing, shared across all tenants.
2. **Per-BOM lines & quotes** — org-scoped; the normalized BOM lines (which double as the
   background-fetch work queue) and their snapshotted prices.

There is deliberately **no separate jobs table**: the `bom_line_items` rows, in their
`pending` state, *are* the work queue, and the quotations screen derives progress by
counting line statuses. See "The full flow" below.

Guiding principle: **component data belongs to the MPN, not to the BOM or the org.**
Enriched data (datasheet, stock, API pricing) is stored **once per component, globally**,
and BOM lines *reference* it. This is what makes shared MPNs across BOMs/projects/orgs
safe — there is nothing per-BOM to overwrite.

Second principle: **live prices are a cache; a project's quotation is a snapshot.**
`component_offers` is a shared cache refreshed every 5 days and overwritten in place. A
project's displayed prices are **copied** out of that cache into `bom_line_quotes` at
sourcing time, and the quotations screen reads only the snapshot — so opening a month-old
project shows the prices as of *its* sourcing run, never today's refreshed ones.

---

## Conventions

Same as the base schema: `uuid` PKs via `gen_random_uuid()`, `created_at` / `updated_at`
as `timestamptz`, status enums over hard deletes. New structural enums:

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Where an API-sourced offer came from.
CREATE TYPE component_source     AS ENUM ('mouser', 'digikey', 'lcsc', 'arrow');

-- A selected quote can also come from a manual/vendor price, hence a superset.
CREATE TYPE quote_source         AS ENUM ('mouser', 'digikey', 'lcsc', 'arrow', 'vendor');

-- Per-line enrichment state. Doubles as the work-queue state machine:
-- pending (queued) -> fetching (claimed) -> sourced | no_source | failed.
CREATE TYPE enrichment_status    AS ENUM ('pending', 'fetching', 'sourced', 'no_source', 'failed');
```

> In the app these become `pgEnum`s derived from shared constants (see
> `src/db/schema/enums.ts`) so the DB enum and the TS union can't drift.

---

# TIER 1 — GLOBAL CATALOG (shared, not org-scoped)

These two tables are **public catalog data** and carry **no `org_id`**. They are read by
every tenant and written only by the sourcing worker. Keeping them org-free is deliberate:
there is one physical row per component/offer regardless of how many orgs reference it, so
the same MPN in a hundred BOMs is enriched once.

## 1. `components`

**What it is.** The canonical master record for one manufacturer part — one row per real
component, keyed by a normalized identity.

**Why it exists.** It's the shared anchor that every BOM line, offer, vendor quote, and
selected quote points at. Datasheet, manufacturer, description, package, HS code — these
are properties of the *part*, identical no matter whose BOM references it, so they live
here once. This is the single most important decision in the layer: it's what prevents
one BOM's data from overwriting another's.

**The key design decision — the identity key.** `mpn_key` is
`normalize(manufacturer) || ':' || normalize(mpn)` and is `UNIQUE`. We key on
**manufacturer + MPN**, not MPN alone, because the same MPN string can exist across
different manufacturers and would otherwise collide into one row. `normalize` is
lowercase + trim + collapse internal whitespace; the raw `mpn` / `manufacturer` are kept
for display. (Packaging variants like `…T6` vs `…T6TR` are treated as the **same**
component today; if orderable-packaging precision is needed later, extend the key rather
than the descriptive columns.)

**Descriptive, not volatile.** Only stable fields live here. Stock and price change
constantly and are per-source, so they belong in `component_offers` (Tier 1, table 2) —
never on the master. `primary_source` records which API populated the descriptive fields
(usually Mouser, but it must fall back to any source that has the part, since Mouser won't
have every MPN).

```sql
CREATE TABLE components (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mpn_key           text NOT NULL UNIQUE,       -- normalize(manufacturer)||':'||normalize(mpn)
  mpn               text NOT NULL,              -- original, for display
  manufacturer      text,                       -- original, for display
  description       text,
  datasheet_url     text,
  category          text,
  package           text,
  lifecycle_status  text,                        -- e.g. 'active','nrnd','obsolete'
  image_url         text,
  hs_code           text,                        -- drives customs-duty calc later
  primary_source    component_source,            -- which API filled the descriptive fields
  last_enriched_at  timestamptz,                 -- freshness anchor for the fetch TTL
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
```

> `last_enriched_at` is the freshness gate: the worker skips re-hitting the four APIs for
> a component fetched within the TTL, which is what dedupes shared MPNs across projects and
> keeps us inside API rate limits.

---

## 2. `component_offers`

**What it is.** One row per `(component, source)` — the volatile, per-vendor data: stock,
lead time, and tiered pricing as fetched from that API.

**Why it exists.** Each of the four APIs returns its own stock and price breaks for a part,
and they differ. Splitting offers out of the master lets one component carry up to four
live offers, refresh each independently, and survive one vendor being down (that source's
row simply isn't updated). It's also the input set the best-price algorithm ranks over.

**A 5-day cache, not the served price.** This table is a shared *cache*, not the record a
project shows. `UNIQUE (component_id, source)` and the worker upserts, so only the current
snapshot per source is kept. Before calling an API the worker checks `fetched_at`: within
the 5-day TTL it **reuses** the cached offer; past it, it refetches and **overwrites** the
row. Because rows are overwritten, the quotations screen must **never** read prices from
here — a project's prices are snapshotted into `bom_line_quotes` at sourcing time (table 5),
which is what keeps a month-old project pinned to its original pricing. This table exists
only to dedupe API calls across projects and to feed those snapshots. If price/stock trends
are needed later, add an append-only `component_offer_history` without touching this one.

**Price breaks as jsonb.** Tiered pricing is a naturally ordered array always read as a
whole (`[{ qty, unit_price }, …]`), so jsonb beats a child table here — no join, and the
break set is opaque to SQL ranking (the algorithm loads the offer, then evaluates breaks
against the target quantity in code). Every offer carries its own `currency` — LCSC bills
CNY, others USD — so landed-cost math can convert at selection time.

```sql
CREATE TABLE component_offers (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component_id         uuid NOT NULL REFERENCES components(id) ON DELETE CASCADE,
  source               component_source NOT NULL,
  supplier_part_number text,                       -- the vendor's own SKU
  stock                integer,                     -- units available at fetch time
  moq                  integer,                     -- minimum order quantity
  order_multiple       integer,                     -- pack / multiple constraint
  lead_time_days       integer,
  currency             char(3) NOT NULL,            -- ISO 4217, e.g. 'USD','CNY'
  packaging            text,                         -- 'Tape & Reel','Cut Tape', ...
  price_breaks         jsonb NOT NULL DEFAULT '[]', -- [{ "qty": 1, "unit_price": 0.42 }, ...]
  raw                  jsonb,                        -- raw API payload, for reprocessing/debug
  fetched_at           timestamptz NOT NULL DEFAULT now(), -- worker reuses if within the 5-day TTL, else refetches
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (component_id, source)
);

CREATE INDEX idx_offers_component ON component_offers(component_id);
```

---

# TIER 2 — PER-BOM LINES & QUOTES (org-scoped)

Everything here is tenant data and is **always** scoped by `org_id`. It connects the
shared catalog above to a specific customer's BOMs.

## 3. `bom_line_items`

**What it is.** The normalized, queryable form of a single BOM line — one row per part on
one BOM file, with its quantity and designators.

**Why it belongs to the BOM file, not the project.** A project can have **several** BOM
files, and quantity-per-board and designators are parsed from *one specific file*. So the
line anchors on `bom_file_id`. `project_id` and `org_id` are denormalized onto the row so
the quotations screen can aggregate across a project's files in one query and so tenant
scoping never needs a join. The same MPN on two different BOM files (even in one project)
is two line rows — correct, since their quantities differ — but both `component_id` values
point at the **same** shared `components` row.

**Its relationship to the jsonb BOM.** `bom_files.updated_bom` (falling back to
`extracted_bom`) stays the user-editable source of truth for BOM *content*. `bom_line_items`
is the normalized projection materialized from it when sourcing starts — it's the anchor
that offers and quotes attach to, which a jsonb array element can't be. Re-materialize on
BOM edit.

**`component_id` is nullable** until the line's MPN is matched/created in the catalog;
`mpn_key` and the raw hints are stored regardless so an unmatched line is still visible
and retryable. `enrichment_status` is what the quotations screen renders per row.

**It is also the work queue.** Rather than a separate jobs table, `enrichment_status`
*is* the queue state: a line is enqueued as `pending`, a worker claims it to `fetching`
(with `FOR UPDATE SKIP LOCKED` so workers don't collide), and finishes it as
`sourced` / `no_source` / `failed`. This is durable (survives deploys), retryable, and
uses only Postgres — no Redis/SQS. `error` holds the failure reason on a `failed` line;
a sweep resets lines stuck in `fetching` (crashed worker) back to `pending`. The partial
index on `enrichment_status` keeps the claim query cheap even as the table grows, and
`(project_id, enrichment_status)` powers the progress count the quotations poll reads.

```sql
CREATE TABLE bom_line_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_file_id        uuid NOT NULL REFERENCES bom_files(id) ON DELETE CASCADE,
  project_id         uuid REFERENCES cs_projects(id) ON DELETE CASCADE,  -- denormalized
  org_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  component_id       uuid REFERENCES components(id) ON DELETE SET NULL,  -- null until matched
  mpn_key            text NOT NULL,               -- normalized key, even before a match
  raw_mpn            text NOT NULL,               -- as it appeared on the BOM
  manufacturer_hint  text,
  description_hint   text,
  quantity_per_board integer,
  designators        text,                         -- 'R1, R4, R7' as parsed
  enrichment_status  enrichment_status NOT NULL DEFAULT 'pending',
  error              text,                         -- failure reason when status = 'failed'
  last_enriched_at   timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_bom_lines_file     ON bom_line_items(bom_file_id);
CREATE INDEX idx_bom_lines_org      ON bom_line_items(org_id);
CREATE INDEX idx_bom_lines_mpn      ON bom_line_items(mpn_key);
-- Progress roll-up per project (the poll's count) + the worker's claim scan.
CREATE INDEX idx_bom_lines_progress ON bom_line_items(project_id, enrichment_status);
CREATE INDEX idx_bom_lines_claim    ON bom_line_items(created_at)
  WHERE enrichment_status = 'pending';
```

---

## 4. `vendor_quotes`

**What it is.** A price for a component supplied **outside** the four APIs — a manual entry
by the buyer's team, or a price a vendor org quoted. Scoped to `(org, component)`.

**Why it's a separate table from `component_offers`.** `component_offers` is public catalog
data with **no `org_id`** — anyone can read it. Vendor/negotiated prices are private tenant
data that must never leak across orgs. Keeping them in a distinct, always-org-scoped table
means a forgotten `WHERE org_id = …` can't expose one org's negotiated price to another.
It's the same tenant-isolation discipline the base schema follows for feature tables.

**Not tied to a BOM line.** A vendor price is for an MPN and is reusable across every BOM
and project in that org, so it anchors on `component_id`, not `bom_line_item_id`. The
best-price algorithm considers it as one more candidate alongside the API offers.

```sql
CREATE TABLE vendor_quotes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  component_id           uuid NOT NULL REFERENCES components(id) ON DELETE CASCADE,
  vendor_org_id          uuid REFERENCES organizations(id) ON DELETE SET NULL,   -- null = manual entry
  provided_by_membership uuid REFERENCES memberships(id) ON DELETE SET NULL,     -- audit: who entered it
  unit_price             numeric(18, 6) NOT NULL,
  currency               char(3) NOT NULL,
  moq                    integer,
  lead_time_days         integer,
  price_breaks           jsonb NOT NULL DEFAULT '[]',
  valid_until            timestamptz,               -- price expiry, if the vendor set one
  notes                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_vendor_quotes_org       ON vendor_quotes(org_id, component_id);
CREATE INDEX idx_vendor_quotes_component ON vendor_quotes(component_id);
```

---

## 5. `bom_line_quotes`

**What it is.** A point-in-time **snapshot** of the prices for one BOM line as they stood
when the line was sourced — **one row per `(line, source)`** for every candidate considered
(each API offer plus any vendor quote), with `is_selected` flagging the winner.

**Why it snapshots, and why the quotations screen reads only here.** `component_offers` is
a cache overwritten every 5 days (table 2). If the screen read prices live from it, a
month-old project would show *today's* prices, not the ones its quotation was built on. So
sourcing **copies** each candidate's numbers onto these rows, and the screen reads only the
snapshot. A later cache refresh cannot change what an old project displays — this is the
answer to "someone opens an old project after a month and must still see its original
pricing."

**One row per candidate, not just the winner.** Snapshotting *every* source (not only the
selected one) means an old project can still show the full vendor comparison exactly as it
was — Mouser vs DigiKey vs LCSC vs Arrow vs vendor — with the picked one flagged.
`is_selected` marks the winner; its `selection_reason` / `algorithm_version` explain the
pick. (If you only ever need the single chosen price, drop the non-selected rows — but then
the historical comparison view is gone.)

**Grouped by run, with history.** Each row carries a `run_id` (a plain UUID stamped per
sourcing pass — not an FK, since there's no jobs table) and `is_current`. Re-sourcing
writes a fresh snapshot set under a new `run_id` and flips the previous set's
`is_current = false`, so every past quotation stays reconstructable while the screen filters
on `is_current = true`. `source` (`quote_source`, includes `'vendor'`) + `source_ref_id`
give provenance back to the offer / vendor quote, but the snapshot is the source of truth,
not a hard join. `price_breaks` is snapshotted too so tiers redisplay faithfully;
`duty_amount` fills in once the customs-duty calc (driven by `components.hs_code`) lands.

```sql
CREATE TABLE bom_line_quotes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_line_item_id   uuid NOT NULL REFERENCES bom_line_items(id) ON DELETE CASCADE,
  run_id             uuid NOT NULL,                 -- groups one sourcing pass's snapshot set
  org_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source             quote_source NOT NULL,        -- 'mouser'|'digikey'|'lcsc'|'arrow'|'vendor'
  source_ref_id      uuid,                          -- soft ptr to the offer / vendor_quote snapshotted
  is_selected        boolean NOT NULL DEFAULT false,-- the winning candidate for this line
  unit_price         numeric(18, 6) NOT NULL,       -- snapshotted at the break quantity
  quantity           integer NOT NULL,              -- break quantity this price is for
  price_breaks       jsonb NOT NULL DEFAULT '[]',   -- full tier snapshot, for faithful redisplay
  stock              integer,                        -- availability at source time
  lead_time_days     integer,
  duty_amount        numeric(18, 6),                -- customs duty, once computed
  landed_cost        numeric(18, 6),                -- converted unit_price*qty + duty
  currency           char(3) NOT NULL,
  selection_reason   text,                          -- set on the selected row: why it won
  algorithm_version  text,
  is_current         boolean NOT NULL DEFAULT true, -- false once a newer run supersedes
  selected_at        timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_line_quotes_line     ON bom_line_quotes(bom_line_item_id, is_current);
CREATE INDEX idx_line_quotes_selected ON bom_line_quotes(bom_line_item_id, is_selected, is_current);
CREATE INDEX idx_line_quotes_org      ON bom_line_quotes(org_id);
```

---

# The full flow — from project creation to a rendered quotation

## A. Project creation writes the work (one transaction)

When a component-sourcing project is created, in a single `transaction()`:

1. Write the `cs_projects` row (the existing flow).
2. For **every** `bom_files` row linked to the project, read its parsed BOM
   (`updated_bom`, falling back to `extracted_bom`) and **materialize one `bom_line_items`
   row per part** — `raw_mpn`, computed `mpn_key`, `quantity_per_board`, `designators`,
   `enrichment_status = 'pending'`, `component_id = NULL`.

That is the entire "enqueue." There is no separate jobs table: the `pending` line rows
**are** the queue. Writing them in the same transaction as the project means a project can
never exist with no work queued, and a crash mid-create rolls back cleanly. (If a BOM file
is added to an existing project later, the same materialize step runs for just that file —
its new `pending` lines simply join the queue.)

## B. The worker drains the queue

A worker loop (in-process now; liftable to a separate container later with no schema
change) repeats:

1. **Claim a batch** of pending lines, skipping locked rows so multiple workers/instances
   don't process the same line:
   ```sql
   UPDATE bom_line_items SET enrichment_status = 'fetching', updated_at = now()
    WHERE id IN (
      SELECT id FROM bom_line_items
       WHERE enrichment_status = 'pending'
       ORDER BY created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 20
    )
   RETURNING *;
   ```
2. **Resolve the component**: upsert `components` by `mpn_key`; set `component_id` on the line.
3. **Check the cache**: if that component's `component_offers` are within the 5-day TTL
   (`fetched_at`), **reuse** them — *no API call* (the shared-MPN dedupe). Otherwise call
   Mouser / DigiKey / LCSC / Arrow (the four **in parallel**), upsert one `component_offers`
   row per source, and refresh the master's descriptive fields + `last_enriched_at`.
4. **Snapshot + rank**: copy every candidate — each source's offer plus any org
   `vendor_quotes` — into `bom_line_quotes` (one row per source, same `run_id`,
   `is_current = true`), rank them, and set `is_selected = true` on the winner with its
   `selection_reason`.
5. **Mark the line done**: `enrichment_status = 'sourced'` (or `no_source` / `failed` with
   `error`), `last_enriched_at = now()`.

Lines are processed by a **bounded parallel pool**, so a 300-line BOM drains in a few
minutes, not serially — and each line is **committed as it finishes**, which is what makes
the screen fill in continuously. **Crash safety:** a periodic sweep resets any line stuck in
`fetching` past a threshold (`updated_at < now() - interval '5 minutes'`) back to `pending`,
so a worker that dies mid-line never strands it.

## C. The quotations screen reads by polling

`GET /projects/:id/quotations` is a plain read the client calls every ~2s — **never**
touching `component_offers`:

- **Progress** is derived from the lines: `count(*)` grouped by `enrichment_status` for the
  project (via `idx_bom_lines_progress`) gives `sourced / total` and whether any are still
  `pending`/`fetching`. When none remain, the client **stops polling**.
- **Rows** come from `bom_line_items` joined to their `is_current` `bom_line_quotes`
  snapshots — the prices frozen at *this* project's sourcing time.
- **Delta option (recommended):** pass `?since=<updated_at cursor>` to return only lines
  that changed since the last poll — the first poll returns all rows, each later poll a
  handful. An `ETag` / `304` makes an unchanged poll almost free.

**Case 1 — opening an already-sourced (old) project.** Every line is already `sourced`; the
first poll returns the complete quotation from that project's snapshot set — its **original**
prices, not today's cache — and the client stops immediately. No API calls, no re-fetch.

**Case 2 — just created a project, sitting on the quotations screen.** The worker is still
draining. Poll 1 shows ~300 rows mostly `pending`; each later poll shows more flipped to
`sourced` with prices filled in. The client merges each response into the table, so rows
visibly fill in until all are done, then polling stops. Because every poll reflects committed
truth, a dropped poll self-heals on the next one.

## D. Re-sourcing (optional, later)

An explicit "refresh prices" action resets the project's lines to `pending` under a **new**
`run_id` and flips the prior snapshots' `is_current = false`. The worker drains them again,
writing a fresh snapshot set; the old set stays for history. This is the only path that pulls
current prices into an existing project.

---

# Why shared MPNs never overwrite each other

The scenario — two BOMs (even in different orgs) sharing five MPNs — is safe by
construction:

- Enriched data (`components`, `component_offers`) is keyed on the component's identity and
  stored **once**, globally. Both BOMs' lines point their `component_id` at the same rows.
- Per-BOM facts (quantity, designators) live on **separate** `bom_line_items` rows, one per
  line per file — so nothing about one BOM's line touches another's.
- Prices are snapshotted per line in `bom_line_quotes` at sourcing time, so the 5-day
  cache refresh of a shared `component_offers` row can't retroactively change what any
  project — new or a month old — already recorded. The cache is live; the quotation is fixed.
- Negotiated/vendor prices are org-scoped in `vendor_quotes`, isolated from the shared
  catalog entirely.

The same MPN appearing twice in one BOM, a BOM re-upload, and the same MPN across projects
in one org all fall out of the same rules for free.

---

## Table summary

| # | Table | Tier | Scope | Purpose |
|---|---|---|---|---|
| 1 | components | Catalog | Global | Canonical part master, keyed on manufacturer+MPN |
| 2 | component_offers | Catalog | Global | Live 5-day **cache** of stock + tiered price per (component, source) |
| 3 | bom_line_items | Lines & quotes | Org (by BOM file) | Normalized BOM line; the anchor for enrichment |
| 4 | vendor_quotes | Lines & quotes | Org | Manual / vendor-supplied prices, isolated from public offers |
| 5 | bom_line_quotes | Lines & quotes | Org | Immutable price **snapshot** per (line, source); winner flagged |

The `pending` `bom_line_items` rows serve as the durable work queue, so no separate jobs
table is needed; the quotations screen polls and derives progress from the line statuses.

## Still open (built when the algorithm lands)

- **MPN normalization function** — the exact `normalize()` used to build `mpn_key`.
- **FX handling** — currency conversion for landed cost across USD/CNY offers.
- **Customs duty** — a `duty_rates` table (HS code × destination country); `components.hs_code`
  is already in place to drive it.
- **Best-price algorithm** — the ranking that writes `bom_line_quotes` (lowest price vs lead
  time vs MOQ fit), versioned via `algorithm_version`.
- **Offer history** — an append-only `component_offer_history` table if price/stock trends
  are needed (current design is latest-only).
