# 38 — the inventory schema: masters, stock and the ledger (final)

The six core tables of the inventory model, field by field.

`materials` is **one row per item the org stocks or buys** — a component, a PCB, an enclosure,
a consumable. `material_packagings` is **one row per form that item comes in** — the same
resistor on a reel and in a bag are two rows. `lots` is **one row per batch received** — what
arrived together and shares a history.

`stock_positions` is **one row per distinguishable pile** — how much of a material, in what
form, in which bin, in which container, of which lot, in what quality state.

`stock_transactions` is **one row per real event** — a receipt, a put-away, an issue.
`stock_movements` is **one row per line of that event** — signed, append-only, the permanent
record of every quantity that ever changed.

Three groups, and the split matters:

|              | Tables                                  | What they are                                             |
| ------------ | --------------------------------------- | --------------------------------------------------------- |
| **Masters**  | `materials`, `material_packagings`      | They describe _things_. Editable.                         |
| **Physical** | `lots`, `stock_positions`               | What is on the shelves _now_. Overwritten as stock moves. |
| **Ledger**   | `stock_transactions`, `stock_movements` | _Why_ it is what it is. Append-only, never edited.        |

The ledger is the source of truth. `stock_positions` can always be rebuilt from it — §6 gives the
query. Not the reverse.

---

## How the manufacturer part number is held

`mpn` and `mpn_key` both live in `specs`. `component_id` is a **column**.

|                | Where           | Why                                                                                                                                                                    |
| -------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mpn`          | `specs.mpn`     | The raw value as printed on the label                                                                                                                                  |
| `mpn_key`      | `specs.mpn_key` | `lower(trim(mpn))`, written by the service alongside it                                                                                                                |
| `component_id` | **column**      | A foreign key cannot live in JSON. Postgres cannot check that an id inside a document points at an existing row, or at one in the same org — rule 1 of the spec design |

**An MPN is not type-specific.** Nearly everything you _buy_ has one — a consumable
(`Alpha OM-340`), an enclosure (`1455N1601BK`), a screw — and what lacks one is what you
_design_: your PCB, your assembly. So both keys are declared as optional members of every branch
of the `specs` union rather than in one.

### 1.2 What the service must guarantee

Putting the key in JSON moves one guarantee out of the database and into the code, and it is
worth stating plainly rather than discovering later.

The partial unique index rejects a second row carrying the same `specs.mpn_key`. It cannot
normalise. Verified against Postgres 18:

```
{"mpn_key": "rc0402fr-0710kl"}   inserted
{"mpn_key": "rc0402fr-0710kl"}   REJECTED — duplicate key
{"mpn_key": "RC0402FR-0710KL"}   ACCEPTED — a second material for the same part
```

So **every write path must derive `mpn_key` itself**, never accept it from a caller:

```ts
specs.mpn_key = specs.mpn?.trim().toLowerCase() || undefined;
```

One helper, called by the create endpoint, the update endpoint, the receiving auto-create path
and any import. A path that forgets it does not fail — it quietly creates a duplicate material,
which then splits that part's stock across two rows.

If that ever bites, the fix is a generated column (`mpn_key text GENERATED ALWAYS AS
(nullif(lower(trim(specs ->> 'mpn')), '')) STORED`) with the index moved onto it. The database
then derives the value and the class of bug disappears. Nothing else in the schema changes.

---

## 1. `materials`

```sql
CREATE TABLE materials (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  material_code            text NOT NULL,                -- MAT-001, allocated by the server
  material_code_key        text NOT NULL,                -- normalised copy, carries uniqueness
  name                     text NOT NULL,
  description              text,
  item_type                material_item_type NOT NULL,
  specs                    jsonb NOT NULL DEFAULT '{}',  -- type-specific fields, Zod-validated
  manufacturer             text,
  component_id             uuid REFERENCES components(id) ON DELETE SET NULL,
  base_uom_id              uuid NOT NULL REFERENCES uoms(id) ON DELETE RESTRICT,
  tracking_method          material_tracking_method NOT NULL DEFAULT 'none',
  status                   material_status NOT NULL DEFAULT 'active',
  created_by_membership_id uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_materials_org_code UNIQUE (org_id, material_code_key),
  CONSTRAINT uq_materials_id_org   UNIQUE (id, org_id),
  CONSTRAINT materials_specs_object_chk CHECK (jsonb_typeof(specs) = 'object')
);

-- One material per MPN per org, but only among the rows that HAVE one. A PCB or an assembly
-- you designed has no MPN, and they must not all collide on NULL.
--
-- Note what this does and does not guarantee: it rejects a second row with the SAME
-- specs.mpn_key, and nothing more. Normalising the value is the service's job (§1.2).
CREATE UNIQUE INDEX uq_materials_org_mpn
  ON materials (org_id, (specs ->> 'mpn_key'))
  WHERE (specs ->> 'mpn_key') IS NOT NULL;

CREATE INDEX idx_materials_org_type ON materials (org_id, item_type);

-- Spec search across any key: specs @> '{"package": "0402"}'
CREATE INDEX idx_materials_specs ON materials USING gin (specs jsonb_path_ops);
```

### Fields

| Field                       | Type            | Why it exists                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                        | uuid PK         | Surrogate key. Every other table points here                                                                                                                                                                                                                                                                                                                                         |
| `org_id`                    | uuid, NOT NULL  | The tenant. Every read is scoped by it. `ON DELETE CASCADE`, so removing an org takes its materials with it                                                                                                                                                                                                                                                                          |
| `material_code`             | text, NOT NULL  | The human-readable code — `MAT-001`. **Allocated by the server** from `org_code_sequences`, never supplied by the caller: a part that arrives and nobody listed must still get a row, and two users choosing a code at the same moment would collide                                                                                                                                 |
| `material_code_key`         | text, NOT NULL  | The normalised copy (trim + lower). The unique constraint is on THIS, not on the raw code, so case and padding cannot be used to register the same code twice                                                                                                                                                                                                                        |
| `name`                      | text, NOT NULL  | What a person calls it. **Required, and half of identity** — a PCB or an enclosure has no manufacturer part number, so the name is what makes the row nameable at all                                                                                                                                                                                                                |
| `description`               | text            | The org's own longer words. Optional                                                                                                                                                                                                                                                                                                                                                 |
| `item_type`                 | enum, NOT NULL  | What kind of thing this is: `component`, `pcb`, `assembly`, `enclosure`, `mechanical`, `consumable`, `tool`, `service`. **It decides which shape `specs` must have**, and which rules apply — a `service` holds no stock. A fixed list, the same for every org: adding a value is a migration                                                                                        |
| `specs`                     | jsonb, NOT NULL | The fields that differ by type — a PCB's layer count, an enclosure's IP rating. See §1.1                                                                                                                                                                                                                                                                                             |
| `manufacturer`              | text            | Who makes it. Kept raw for display; nullable, because you make your own PCBs                                                                                                                                                                                                                                                                                                         |
| `component_id`              | uuid            | The row in the global `components` catalogue, when the part is known there. **Nullable on purpose** — an org must be able to stock a part the catalogue has never seen. Where it is set, the datasheet, HSN code, MSL level and RoHS status are inherited rather than copied. `SET NULL`, because losing a catalogue entry must never delete the record of stock you physically hold |
| `base_uom_id`               | uuid, NOT NULL  | **The unit every quantity in the whole model is counted in.** A reel holding 5,000 is stored as 5000, never as 1 reel. `uoms` is platform-wide with no `org_id`, so this is a plain FK. `RESTRICT`, because a unit named by historical quantities must keep resolving                                                                                                                |
| `tracking_method`           | enum, NOT NULL  | `none`, `batch` or `serial` — whether a receipt must name a lot. **Locked once any movement names the material**: a zero balance does not erase the batch numbers already in its history                                                                                                                                                                                             |
| `status`                    | enum, NOT NULL  | `active` or `disabled`. Retirement, never deletion — a disabled material still appears in history                                                                                                                                                                                                                                                                                    |
| `created_by_membership_id`  | uuid            | Who added it. `SET NULL`, so a departed member does not take the row with them                                                                                                                                                                                                                                                                                                       |
| `created_at` / `updated_at` | timestamptz     | Audit timestamps                                                                                                                                                                                                                                                                                                                                                                     |

### Constraints and indexes

| Name                         | What it guarantees                                                                                                                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uq_materials_org_code`      | One material code per org. On the normalised key, so `mat-001` and `MAT-001 ` cannot both exist                                                                                                                                                     |
| `uq_materials_id_org`        | Redundant on its own — `id` is already unique — and that is the point. It is the **target for composite foreign keys**: a child names `(material_id, org_id)`, so the FK proves the row belongs to the same tenant, not merely that it exists       |
| `materials_specs_object_chk` | `specs` is a JSON **object**, not an array or a bare string. The only thing the database checks inside the column                                                                                                                                   |
| `uq_materials_org_mpn`       | One material per MPN per org, **partial** — only among rows that have one, so everything you designed does not collide on NULL. On `specs->>'mpn_key'`, so it rejects an exact repeat and relies on the service to have normalised the value (§1.2) |
| `idx_materials_org_type`     | "Show me every PCB" — the list screen's filter                                                                                                                                                                                                      |
| `idx_materials_specs` (GIN)  | Containment search over any spec key                                                                                                                                                                                                                |

### 1.1 `specs` — the type-specific fields

One jsonb column instead of a table per item type. A new spec field is then a change to one Zod
schema: no migration, no new table.

**Zod is the schema, because the database checks nothing inside the JSON.** One schema per item
type, combined into a discriminated union on `item_type`, `.strict()` so an unknown key is
refused rather than silently stored. A PCB whose `layers` is `"four"` is a 400 and never reaches
the database.

Three rules keep it from becoming a dumping ground:

1. **No references to other rows.** A drawing, a gerber file, a BOM is a real FK column. The
   database cannot check that an id inside JSON points at an existing row, or at one in the same
   org.
2. **Anything the code acts on is a column, not a spec.** Shelf life, tracking method, MSL once
   put-away enforces it — if the stock service reads it to make a decision, it is a column, so a
   missing value is a database error and not a runtime surprise. **`specs` is for what is shown,
   searched and filtered, and decides nothing.**
3. **Changing a field's meaning needs a backfill.** Rows written before a Zod change keep their
   old shape. Adding an optional field is free; renaming one, or making one required, needs a
   one-off script run alongside the change. This applies to `mpn`: it is the one key the
   database reads through (via the generated `mpn_key`), so moving or renaming it breaks the
   uniqueness index until every row is rewritten.

**`mpn` and `mpn_key` are declared in every branch** of the union, optional throughout, because
almost anything purchased has one and only what you design does not. They are the exception to
"specs are type-specific", and the one pair the database reads through — see §1.2 for what the
service must guarantee about them.

| item_type    | Example `specs`                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `component`  | `{"mpn": "RC0402FR-0710KL", "mpn_key": "rc0402fr-0710kl", "package": "0402", "value": "10k"}`                   |
| `consumable` | `{"mpn": "Alpha OM-340", "mpn_key": "alpha om-340", "alloy": "SAC305"}`                                         |
| `enclosure`  | `{"mpn": "1455N1601BK", "mpn_key": "1455n1601bk", "material": "abs", "ipRating": "IP54"}`                       |
| `pcb`        | `{"layers": 4, "thicknessMm": 1.6, "baseMaterial": "fr4", "surfaceFinish": "enig"}` — no `mpn`: you designed it |
| `assembly`   | `{"firmwareVersion": "1.4.2", "testCoverage": "ict_and_functional"}`                                            |

**Searching.** The GIN index serves containment (`specs @> '{"surfaceFinish": "enig"}'`).
A **range** search (`thicknessMm > 1.5`) is not served by it and needs its own expression index
on that one field — which is a migration per field, so add one only when a query plan shows it
is needed.

---

## 2. `material_packagings`

```sql
CREATE TABLE material_packagings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL,
  material_id         uuid NOT NULL,
  packaging_id        uuid NOT NULL REFERENCES packagings(id) ON DELETE RESTRICT,
  typical_quantity    bigint,                        -- a hint only, never used in maths
  specs               jsonb NOT NULL DEFAULT '{}',   -- form-specific fields, Zod-validated
  is_default_purchase boolean NOT NULL DEFAULT false,
  status              material_status NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_material_packagings        UNIQUE (material_id, packaging_id),
  CONSTRAINT uq_material_packagings_id_org UNIQUE (id, org_id),
  CONSTRAINT material_packagings_typical_qty_chk
    CHECK (typical_quantity IS NULL OR typical_quantity > 0),
  CONSTRAINT material_packagings_specs_object_chk CHECK (jsonb_typeof(specs) = 'object'),
  CONSTRAINT material_packagings_material_fk FOREIGN KEY (material_id, org_id)
    REFERENCES materials (id, org_id) ON DELETE CASCADE
);

-- At most one default purchase form per material.
CREATE UNIQUE INDEX uq_material_packagings_default ON material_packagings (material_id)
  WHERE is_default_purchase;
```

### Why this table exists

Some facts depend on **how a part is packed**, not on what it is. A resistor on a reel has a
reel diameter, a tape width and a pitch; the same resistor in a bag has none of those. A PCB
delivered as a panel has a panel layout; the same PCB as single boards does not.

These cannot live in `materials.specs`, because **one material comes in several forms at once.**

> **The rule:** true of the part however it is packed → `materials.specs`.
> True only in one form → `material_packagings.specs`.

### Fields

| Field                       | Type              | Why it exists                                                                                                                                                                                                                                                   |
| --------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid PK           | Surrogate key                                                                                                                                                                                                                                                   |
| `org_id`                    | uuid, NOT NULL    | Denormalised from the parent so every tenant-scoped read stays single-table. **No direct FK to `organizations`** — the composite FK below is what keeps the copy honest, and it is stronger: it proves this row's org matches its material's                    |
| `material_id`               | uuid, NOT NULL    | The material this is a form of                                                                                                                                                                                                                                  |
| `packaging_id`              | uuid, NOT NULL    | Which form — reel, tray, tube, bag, box, strip. Points at the existing **`packagings` master**, platform-wide with no `org_id`, so a plain FK. No new list of forms is introduced. `RESTRICT`, because last March's receipt names the form its goods arrived in |
| `typical_quantity`          | bigint            | **A hint, never used in arithmetic.** "This part usually comes 5,000 to a reel", used to pre-fill the count on a GRN form where the storekeeper confirms or corrects it. Nullable                                                                               |
| `specs`                     | jsonb, NOT NULL   | Form-specific fields — reel diameter, tape width, panel layout. Same Zod rules as `materials.specs`                                                                                                                                                             |
| `is_default_purchase`       | boolean, NOT NULL | The form a new PO line is pre-filled with                                                                                                                                                                                                                       |
| `status`                    | enum, NOT NULL    | Retirement, never deletion                                                                                                                                                                                                                                      |
| `created_at` / `updated_at` | timestamptz       | Audit timestamps                                                                                                                                                                                                                                                |

### Constraints and indexes

| Name                                   | What it guarantees                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `uq_material_packagings`               | One row per (material, form). Two "Reel" rows for one part would be two conflicting descriptions of the same thing      |
| `uq_material_packagings_id_org`        | The composite-FK target, as on `materials` — a stock position names `(material_packaging_id, org_id)`                   |
| `material_packagings_typical_qty_chk`  | A hint of zero or less is a typo, not a quantity                                                                        |
| `material_packagings_specs_object_chk` | `specs` is a JSON object                                                                                                |
| `material_packagings_material_fk`      | Composite `(material_id, org_id)` → `materials (id, org_id)`. **Cascades**: removing a material takes its forms with it |
| `uq_material_packagings_default`       | Partial unique — at most **one** default purchase form per material                                                     |

### There is no fixed quantity per pack

Reels of the same part arrive holding 400, 3,000 or 5,000, and a reel that has been picked from
holds whatever is left. **How much is on a reel is never a fact about the material.** It belongs
to that one reel, and is recorded as its stock position's quantity when it is received.

That is why `typical_quantity` is only a form hint, and why nothing converts "1 reel" into a
number of pieces.

### What goes where

| Item type  | `materials.specs` — true in every form | Form         | `material_packagings.specs`                                    |
| ---------- | -------------------------------------- | ------------ | -------------------------------------------------------------- |
| Component  | package 0402, value 10k, tolerance 1%  | Reel         | `{"reelDiameterIn": 7, "tapeWidthMm": 8, "pitchMm": 2}`        |
| Component  | _(same)_                               | Cut tape     | `{"tapeWidthMm": 8, "pitchMm": 2}`                             |
| Component  | package QFP-100                        | Tray         | `{"matrix": "6x15", "maxBakeTempC": 125}`                      |
| PCB        | 4 layers, ENIG, 100 × 80 mm            | Single board | `{}`                                                           |
| PCB        | _(same)_                               | Panel        | `{"layout": "2x3", "railWidthMm": 5, "separation": "v_score"}` |
| Consumable | SAC305 alloy                           | Jar          | `{"openLifeHours": 72}`                                        |

### Example rows

| id  | material                | form     | typical_quantity | default |
| --- | ----------------------- | -------- | ---------------- | ------- |
| MP1 | MAT-001 (STM32)         | Tray     | 160              | ✓       |
| MP2 | MAT-001 (STM32)         | Cut tape | _(null)_         |         |
| MP3 | MAT-002 (10k 0402)      | Reel     | 5000             | ✓       |
| MP4 | MAT-003 (Main board v2) | Panel    | _(null)_         | ✓       |

---

---

## 3. `lots`

One row per **batch**: material that arrived together and shares a history — the same supplier,
the same date code, the same expiry.

```sql
CREATE TABLE lots (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  material_id           uuid NOT NULL,
  lot_code              text NOT NULL,          -- our handle for this batch
  lot_code_key          text NOT NULL,          -- normalised copy, carries uniqueness
  manufacturer_lot_code text,                   -- the code the PART's maker assigned
  supplier_name         text,                   -- frozen: who supplied THIS batch
  received_date         timestamptz,            -- when it landed
  date_code             text,                   -- '2418' = week 18 of 2024
  manufacturing_date    date,
  expiry_date           date,                   -- NULL = does not expire
  source_grn_line_id    uuid,                   -- NULL for an opening balance
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_lots_material_code UNIQUE (org_id, material_id, lot_code_key),
  CONSTRAINT uq_lots_id_org        UNIQUE (id, org_id),
  CONSTRAINT lots_material_fk FOREIGN KEY (material_id, org_id)
    REFERENCES materials (id, org_id),
  CONSTRAINT lots_grn_line_fk FOREIGN KEY (source_grn_line_id, org_id)
    REFERENCES grn_lines (id, org_id),
  CONSTRAINT lots_expiry_after_manufacture_chk
    CHECK (expiry_date IS NULL OR manufacturing_date IS NULL OR expiry_date > manufacturing_date)
);

-- THE RECALL QUERY: a manufacturer names THEIR lot, and this answers it against stock on hand
-- rather than against receipt history.
CREATE INDEX idx_lots_org_mfr_code ON lots (org_id, manufacturer_lot_code);

-- FEFO picking, and the "what expires in the next 30 days" sweep. Partial, because most lots
-- never expire and would otherwise bloat an index nothing reads them through.
CREATE INDEX idx_lots_org_expiry ON lots (org_id, expiry_date) WHERE expiry_date IS NOT NULL;

CREATE INDEX idx_lots_org_material ON lots (org_id, material_id);
```

### A lot is not a GRN line

This is the grain that matters. `grn_lines` records **one package** — a lot arriving as three
reels is three rows there. For stock, the **batch** is the unit of work: those three reels are
ONE row here.

Keyed the other way, FEFO would see three rows with identical expiry, and _"do I have any of
this batch left?"_ would be a GROUP BY instead of a lookup.

### Fields

| Field                       | Type           | Why it exists                                                                                                                                                                                                                                                                |
| --------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid PK        | Surrogate key. A stock position names a lot by this                                                                                                                                                                                                                          |
| `org_id`                    | uuid, NOT NULL | The tenant                                                                                                                                                                                                                                                                   |
| `material_id`               | uuid, NOT NULL | Which material this is a batch of                                                                                                                                                                                                                                            |
| `lot_code`                  | text, NOT NULL | **Our** handle for the batch. Distinct from the two supplier-authored codes, because a lot can exist without either — an opening balance, a production output, a pile found in a drawer                                                                                      |
| `lot_code_key`              | text, NOT NULL | Normalised copy (trim + lower). Uniqueness is on this, so the same batch cannot be registered twice under different spacing                                                                                                                                                  |
| `manufacturer_lot_code`     | text           | The code the **part's maker** assigned. This is the one a recall names, and it is the same string across every distributor who resold that batch — which is why it has its own index                                                                                         |
| `supplier_name`             | text           | Who supplied this batch, **frozen at receipt**. A snapshot, not a link — see below                                                                                                                                                                                           |
| `received_date`             | timestamptz    | When it landed. Denormalised from the GRN because `source_grn_line_id` is nullable, and ageing reads it directly                                                                                                                                                             |
| `date_code`                 | text           | What is printed on the label — `2418` for week 18 of 2024. Kept raw beside the parsed date so a parser that reads a format wrong can be re-run over what is already held                                                                                                     |
| `manufacturing_date`        | date           | Parsed, where the label states one or the date code yields one                                                                                                                                                                                                               |
| `expiry_date`               | date           | **NULL means this batch does not expire** — a resistor does not. Computed from the material's shelf-life policy at receipt rather than re-keyed at the bench, so one material cannot have two shelf lives depending on who typed the GRN                                     |
| `source_grn_line_id`        | uuid           | The package it came in, and through it the receipt, the PO and the invoice. **Nullable on purpose** — an opening balance, production output or a cycle-count discovery has no GRN, and if a lot could only exist via one you could not load your existing shelves on day one |
| `created_at` / `updated_at` | timestamptz    | `updated_at` because a corrected expiry or a late date code is a real edit                                                                                                                                                                                                   |

### Constraints and indexes

| Name                                | What it guarantees                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `uq_lots_material_code`             | One lot code per material per org. Scoped to the material, so two different parts may both have a batch called `A1` |
| `uq_lots_id_org`                    | The composite-FK target — a stock position names `(lot_id, org_id)`                                                 |
| `lots_material_fk`                  | Composite, so a lot cannot belong to another tenant's material                                                      |
| `lots_grn_line_fk`                  | Composite, same reason. No cascade: losing a GRN line must not delete the record of stock you hold                  |
| `lots_expiry_after_manufacture_chk` | An expiry before manufacture is a typo, and one that reaches stock makes FEFO issue the wrong batch first           |
| `idx_lots_org_mfr_code`             | The recall query                                                                                                    |
| `idx_lots_org_expiry` (partial)     | FEFO, and the expiry sweep                                                                                          |

### `supplier_name` is a snapshot, not a link

It records who supplied **this batch** and is never updated. That is deliberate and matches how
the rest of the schema freezes facts at a transaction — the same reasoning as
`invoices.billing_snapshot`.

The **live** link is reachable when there is one: `source_grn_line_id` → `grn_lines` → `inwards`,
which carries `vendor_org_id` (an org on the platform) and `vendor_name` (a supplier that is
not). So nothing is lost by keeping a plain name here.

What it does **not** support is aggregating by vendor across lots — `Elecbits` and `elecbits pvt
ltd` are two strings. If "every lot from this vendor" becomes a screen, add a nullable
`supplier_org_id` beside the name rather than trying to match on text.

### One thing this table cannot express

There is no `status` column, so **a recall cannot be recorded.** When a manufacturer says batch
`PNL-2609-77` is defective, there is nowhere to mark it, and nothing stops the material being
issued the next morning.

The earlier draft carried `lot_status` (`active`, `expired`, `consumed`, `blocked`) for exactly
this. `expired` and `consumed` are both derivable — expiry from `expiry_date`, consumption from
the positions — but **`blocked` is not**: it is a decision somebody makes, and a decision needs
somewhere to live.

If recalls are in scope, one column covers it:

```sql
status lot_status NOT NULL DEFAULT 'active'   -- active | blocked
```

and the posting path refuses to issue from a blocked lot while still allowing it to be returned
or scrapped.

### Example rows

| lot_code       | manufacturer_lot_code | date_code | expiry_date | supplier_name | source_grn_line |
| -------------- | --------------------- | --------- | ----------- | ------------- | --------------- |
| `LOT-R55-2418` | `LOT-R55-2418`        | `2418`    | _(null)_    | Mouser        | G91-L1          |
| `PNL-2609-77`  | `PNL-2609-77`         | `2609`    | 2027-02-23  | PCBWAY        | G92-L1          |
| `OPENING-0001` | _(null)_              | _(null)_  | _(null)_    | _(null)_      | _(null)_        |

The third is a go-live opening balance: our own code, no supplier codes, no GRN.

---

## 4. `stock_positions`

**One row per pile you could walk up to and point at.**

That is the whole idea, and it is worth deriving rather than accepting, because every column in
the grain is the answer to a question a single number cannot answer.

### Why one number is not enough

You have 5,000 resistors. Store one number and it breaks on the first real question:

| Question          | What breaks                                                                                             | What it forces          |
| ----------------- | ------------------------------------------------------------------------------------------------------- | ----------------------- |
| _Where are they?_ | 3,000 on one shelf, 2,000 on another. One number cannot say where to walk                               | `bin_id`                |
| _Which batch?_    | The vendor recalls batch R55. Some of that shelf is R55, some is not                                    | `lot_id`                |
| _Can I use them?_ | 20 failed inspection. Subtract them and they vanish from the system while still sitting in the building | `quality_state`         |
| _Which reel?_     | Two reels in one bin. A picker takes from **one** — probably the half-used one                          | `container_id`          |
| _Reel or bag?_    | The pick-and-place can load a reel and cannot load a bag. Same count, not the same thing                | `material_packaging_id` |

So a position is not "stock for a part". It is **one pile**, and two piles are separate rows when
they differ in any way that would make someone treat them differently.

### The 5,000 resistors, as rows

| material | form  | bin     | container | lot | state    | qty  |
| -------- | ----- | ------- | --------- | --- | -------- | ---- |
| Res 10k  | reel  | BIN-A01 | REEL-0042 | R55 | accepted | 3000 |
| Res 10k  | reel  | BIN-A01 | REEL-0043 | R55 | accepted | 1500 |
| Res 10k  | loose | BIN-B02 | —         | R56 | accepted | 480  |
| Res 10k  | reel  | BIN-QA  | REEL-0042 | R55 | rejected | 20   |

Four piles, and now every question has an answer: **how many** (5,000), **how many usable**
(4,980), **recall R55** (rows 1, 2, 4 — go to BIN-A01 and BIN-QA), **give me a full reel**
(row 1 or 2, never row 3), **what is rejected** (20, in BIN-QA, not vanished).

### A new row appears when the pile differs — not per box

A shipment of 1,000 resistors in two boxes of 500 is **one lot**, and:

- both boxes into **different bins** → two positions
- both into the **same bin**, boxes not labelled → **one position of 1,000**; they merge, because
  nobody would ask for "the second box"
- same bin, each box a labelled container → two positions

### The DDL

```sql
CREATE TABLE stock_positions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  material_id           uuid NOT NULL,
  material_packaging_id uuid,               -- the form: reel, tray, loose; NULL = unspecified
  bin_id                uuid NOT NULL,
  container_id          uuid,               -- the tray / tube / reel, if any
  lot_id                uuid,
  quality_state         stock_quality_state NOT NULL,
  quantity              bigint NOT NULL DEFAULT 0,
  reserved_quantity     bigint NOT NULL DEFAULT 0,
  first_received_at     timestamptz,
  last_movement_at      timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT stock_positions_quantity_chk CHECK (quantity >= 0),
  CONSTRAINT stock_positions_reserved_chk
    CHECK (reserved_quantity >= 0 AND reserved_quantity <= quantity),

  CONSTRAINT uq_stock_positions_grain
    UNIQUE NULLS NOT DISTINCT (org_id, material_id, material_packaging_id, bin_id,
                               container_id, lot_id, quality_state),
  CONSTRAINT uq_stock_positions_id_org UNIQUE (id, org_id),

  CONSTRAINT stock_positions_material_fk  FOREIGN KEY (material_id, org_id)
    REFERENCES materials (id, org_id),
  CONSTRAINT stock_positions_packaging_fk FOREIGN KEY (material_packaging_id, org_id)
    REFERENCES material_packagings (id, org_id),
  CONSTRAINT stock_positions_bin_fk       FOREIGN KEY (bin_id, org_id)
    REFERENCES bins (id, org_id),
  CONSTRAINT stock_positions_container_fk FOREIGN KEY (container_id, org_id)
    REFERENCES containers (id, org_id),
  CONSTRAINT stock_positions_lot_fk       FOREIGN KEY (lot_id, org_id)
    REFERENCES lots (id, org_id)
);

-- "How much of this material do we have, anywhere" — behind every item screen.
CREATE INDEX idx_stock_positions_material ON stock_positions (org_id, material_id);

-- "What is in this bin" — the cycle count, and the mixed-item check on put-away.
CREATE INDEX idx_stock_positions_bin ON stock_positions (bin_id);

-- Recall: every pile of a batch, and FEFO's second step once the lot order is known.
CREATE INDEX idx_stock_positions_lot ON stock_positions (org_id, lot_id);
```

### Fields

| Field                   | Type               | Why it exists                                                                                                                                                                                                                                                           |
| ----------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `material_id`           | uuid, NOT NULL     | What this pile is                                                                                                                                                                                                                                                       |
| `material_packaging_id` | uuid               | The form it is in. NULL means unspecified — see the warning below                                                                                                                                                                                                       |
| `bin_id`                | uuid, **NOT NULL** | Where it is. The **only** location column: a bin already determines its shelf, rack, aisle, zone and warehouse by walking its parents, and storing those too would give six ways to record one fact. _"Somewhere in warehouse 2"_ is not a place stock can be booked to |
| `container_id`          | uuid               | Which physical carrier — this tray, this reel. Nullable, because loose stock on a shelf is normal                                                                                                                                                                       |
| `lot_id`                | uuid               | Which batch. Nullable only when the material's `tracking_method` is `none`                                                                                                                                                                                              |
| `quality_state`         | enum, NOT NULL     | `unverified`, `accepted`, `hold`, `rejected`. **Only `accepted` can be reserved or issued**                                                                                                                                                                             |
| `quantity`              | bigint, NOT NULL   | On hand, in the material's base unit. `CHECK >= 0` is the floor — the negative-stock guard                                                                                                                                                                              |
| `reserved_quantity`     | bigint, NOT NULL   | How much of this pile is promised. A **projection** — see below                                                                                                                                                                                                         |
| `first_received_at`     | timestamptz        | Set once, never moved. Ageing and slow-moving analysis are measured from it, which is why a row that reaches zero is kept rather than deleted                                                                                                                           |
| `last_movement_at`      | timestamptz        | When it last changed                                                                                                                                                                                                                                                    |

### Constraints and indexes

| Name                           | What it guarantees                                                                                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uq_stock_positions_grain`     | **The grain.** `NULLS NOT DISTINCT` is load-bearing: five of those columns are nullable, and under Postgres' default every NULL is distinct — so two rows for the same lot-less, container-less pile would both insert, and the balance would silently split in two while every constraint still passed |
| `stock_positions_quantity_chk` | A pile cannot go negative                                                                                                                                                                                                                                                                               |
| `stock_positions_reserved_chk` | You cannot promise more than is there                                                                                                                                                                                                                                                                   |
| the five composite FKs         | Each proves the referenced row belongs to the **same tenant**, not merely that it exists                                                                                                                                                                                                                |

### `reserved_quantity` is a projection

It is the sum of the open `reservation_allocations` pointing at this position — the same
relationship `quantity` has to `stock_movements`, one level up.

That means it must be maintained **in the same transaction** as the allocation, and it needs its
own reconciliation query. A stored number that summarises rows elsewhere can drift, and the only
defence is being able to check it.

### Two things that will bite

**1. `container_id` and `bin_id` are two sources of truth.** The position says the reel is in
BIN-A01; `containers.current_bin_id` also says where the reel is. They can disagree.

Decide which is authoritative. It should be the **position** — moving an occupied container is a
stock movement, not a field edit — with the posting path updating the container to match.

**2. `material_packaging_id` NULL means "unspecified".** Combined with `NULLS NOT DISTINCT`, a
receipt that records the form and one that does not create **two piles of the same material in
the same bin**, which is almost never what anyone meant.

Either make it NOT NULL with a `loose` row in `packagings`, or accept it and require receiving to
always record a form.

### What this table cannot express

**Serial numbers.** `material_tracking_method` includes `serial`, and the examples in §1 declare
`MAT-003 Main board v2` and `MAT-005 Controller assembly v1` as serial-tracked — but there is no
serial column anywhere in this schema. A material can be declared serial-tracked and then have
nowhere to put the serial.

The cheapest fix puts it on the position, which is what a serialised unit physically is:

```sql
serial text,                                   -- part of the grain

CONSTRAINT stock_positions_serial_qty_chk
  CHECK (serial IS NULL OR quantity = 1),      -- a serialised unit is exactly one

CREATE UNIQUE INDEX uq_stock_positions_serial
  ON stock_positions (org_id, material_id, serial) WHERE serial IS NOT NULL;
```

**Customer-supplied (free-issue) material.** There is no owner column, so customer-owned stock
mixes with your own and can be promised to another project. `owner_type` (`own` / `customer`)
plus `owner_org_id` in the grain, with every sell-side read filtering `owner_type = 'own'`.

**Retention samples.** IQC keeps 5 of 100. Their quality decision is still **accepted**, so it
cannot be a quality state, but they must not be issued. A `retention boolean` in the grain makes
95 and 5 two rows, which is what structurally stops the 5 being counted twice.

All three are **grain dimensions**. Adding one later means rewriting every row and recomputing
every balance on live stock, which is why they are worth deciding now rather than after.

---

## The ledger: why `stock_positions` is not enough

`stock_positions` holds how much is there **now**. Keeping it correct means overwriting it — 3000
becomes 2500 becomes 2847 — and **overwriting destroys the past**.

Monday, BIN-A01 held 3,000 resistors. Friday it holds 2,847. Who took 153, when, and why? The
position cannot answer. The old number is simply gone.

So the whole ledger follows from one sentence:

> **Never change a quantity without writing down, permanently, why it changed.**

`stock_movements` is the writing-down. `stock_positions` is only the running total of it.

### Why that takes two tables, not one

Because a real event almost never touches one pile. Moving 500 resistors out of quarantine onto
the shelf is **two** lines:

| line | pile                 | change   |
| ---- | -------------------- | -------- |
| 1    | BIN-QA, `unverified` | **−500** |
| 2    | BIN-A01, `accepted`  | **+500** |

With movements alone those are two unrelated rows, and nothing says they are the same act. Read
separately they look like 500 units **lost** in QA and 500 units that **appeared from nowhere**
on the shelf.

`stock_transactions` is the row that says _these lines are one fact_. One header, N lines — and
for a move the lines sum to zero, because nothing was created or destroyed, only relocated.

This is double-entry bookkeeping, exactly:

| Accounting           | Here                      |
| -------------------- | ------------------------- |
| journal entry        | `stock_transactions` (§5) |
| debit / credit lines | `stock_movements` (§6)    |
| account balance      | `stock_positions` (§4)    |

---

## 5. `stock_transactions`

One row per real event. This is what a posting returns a reference to.

```sql
CREATE TABLE stock_transactions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  transaction_no          text NOT NULL,        -- STX-0001, per org
  kind                    stock_transaction_kind NOT NULL,
  source_type             text,                 -- 'grn_line' | 'project_issue' | 'adjustment' ...
  source_id               uuid,
  project_id              uuid,                 -- set on issues to a project
  reverses_transaction_id uuid,
  reason                  text,                 -- required for adjustment and reversal
  idempotency_key         text NOT NULL,
  posted_by_membership_id uuid REFERENCES memberships(id) ON DELETE SET NULL,
  posted_at               timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_stock_transactions_no          UNIQUE (org_id, transaction_no),
  CONSTRAINT uq_stock_transactions_idempotency UNIQUE (org_id, idempotency_key),
  CONSTRAINT uq_stock_transactions_reverses    UNIQUE (org_id, reverses_transaction_id),
  CONSTRAINT uq_stock_transactions_id_org      UNIQUE (id, org_id),

  CONSTRAINT stock_transactions_project_fk  FOREIGN KEY (project_id, org_id)
    REFERENCES projects (id, org_id),
  CONSTRAINT stock_transactions_reverses_fk FOREIGN KEY (reverses_transaction_id, org_id)
    REFERENCES stock_transactions (id, org_id)
);

CREATE INDEX idx_stock_transactions_source ON stock_transactions (org_id, source_type, source_id);
```

### Fields

| Field                       | Type                  | Why it exists                                                                                                                                                                                                                                  |
| --------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transaction_no`            | text, NOT NULL        | The human handle — `STX-0001`, per org. What a person quotes in a dispute; a uuid is not something anyone reads aloud                                                                                                                          |
| `kind`                      | enum, NOT NULL        | What sort of event this was. See the note below — its values overlap `reason` and must be settled                                                                                                                                              |
| `source_type` + `source_id` | text + uuid           | The thread back to the document that caused it. Text + id rather than one nullable FK per kind, so adding "count sheet" as a cause is a new string, not a migration. The cost is no referential integrity on that pointer — a deliberate trade |
| `project_id`                | uuid                  | Set on issues, so project consumption is a query on this table rather than a join through the source                                                                                                                                           |
| `reverses_transaction_id`   | uuid                  | The transaction this one undoes. NULL for ordinary postings                                                                                                                                                                                    |
| `reason`                    | text                  | Free text, **required for adjustments and reversals**. An unexplained correction is the thing an audit stops on                                                                                                                                |
| `idempotency_key`           | text, NOT NULL        | Retry safety — see below                                                                                                                                                                                                                       |
| `posted_by_membership_id`   | uuid                  | Who did it. `ON DELETE SET NULL`, because a departed employee must not take the history with them                                                                                                                                              |
| `posted_at`                 | timestamptz, NOT NULL | When. The ledger's ordering                                                                                                                                                                                                                    |

### `idempotency_key` — the column that stops stock doubling

The network drops after the database commits but before the response arrives, so the client
retries. Without this column you now have 2,000 resistors instead of 1,000.

The principle: **an event that happened once must be recordable only once.** The server derives
the key from the event's own identity — `grn_line:<id>:receipt`, `iqc-release:<taskId>` — never
from the client. A double-clicked IQC approval then collides on
`uq_stock_transactions_idempotency` and the second attempt is a no-op rather than a duplicate.

### `reverses_transaction_id` — why corrections are new rows

You cannot un-happen a fact. Deleting a wrong entry also deletes the evidence that you made a
mistake, and an auditor cannot verify what they cannot see. So a correction is a **new**
transaction whose movements are the original's, negated. The original is never edited.

`uq_stock_transactions_reverses` is the real protection: reverse the same receipt twice and you
have invented 1,000 resistors out of an apology. Postgres' default `NULLS DISTINCT` is what makes
this work — every un-reversing transaction has NULL here, and NULLs do not collide.

### Constraints and indexes

| Name                                | What it guarantees                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `uq_stock_transactions_no`          | Transaction numbers are unique per tenant, not globally — two orgs may both have `STX-0001`                |
| `uq_stock_transactions_idempotency` | A retry cannot post twice                                                                                  |
| `uq_stock_transactions_reverses`    | A transaction can be reversed at most once                                                                 |
| `uq_stock_transactions_id_org`      | Exists so **other** tables can hold composite FKs into this one                                            |
| `idx_stock_transactions_source`     | "Show me everything this GRN line caused" — the traceability read, and how a reversal finds what to negate |

---

## 6. `stock_movements`

The in-and-out history. **Append-only: rows are inserted, never updated or deleted.**

```sql
CREATE TABLE stock_movements (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL,
  transaction_id        uuid NOT NULL,
  position_id           uuid NOT NULL,
  material_id           uuid NOT NULL,
  material_packaging_id uuid,
  bin_id                uuid NOT NULL,
  container_id          uuid,
  lot_id                uuid,
  quality_state         stock_quality_state NOT NULL,
  quantity              bigint NOT NULL,       -- SIGNED: + in, − out, in the base unit
  balance_after         bigint NOT NULL,       -- the position's quantity after this line
  entered_quantity      bigint,                -- what the user typed, e.g. 2
  entered_uom_id        uuid REFERENCES global_uoms(id),  -- the unit typed, e.g. kg against a base of g
  created_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT stock_movements_nonzero_chk CHECK (quantity <> 0),

  CONSTRAINT stock_movements_transaction_fk FOREIGN KEY (transaction_id, org_id)
    REFERENCES stock_transactions (id, org_id) ON DELETE CASCADE,
  CONSTRAINT stock_movements_position_fk FOREIGN KEY (position_id, org_id)
    REFERENCES stock_positions (id, org_id),
  CONSTRAINT stock_movements_material_fk FOREIGN KEY (material_id, org_id)
    REFERENCES materials (id, org_id)
);

-- The reconciliation query and the per-item statement both drive off this.
CREATE INDEX idx_stock_movements_position ON stock_movements (position_id);
```

### Fields

| Field                                 | Type                  | Why it exists                                                                                                                                                                                                                                                                                |
| ------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transaction_id`                      | uuid, NOT NULL        | Which event this line belongs to. `ON DELETE CASCADE` is safe only because transactions are themselves never deleted                                                                                                                                                                         |
| `position_id`                         | uuid, NOT NULL        | Which pile changed. The join that makes reconciliation possible                                                                                                                                                                                                                              |
| `material_id` … `quality_state`       |                       | **Denormalised copies of the position's grain.** Deliberate: they are what the pile _was_ at that instant, and they let history be read without joining `stock_positions` — which is a mutable table whose grain columns should never change, but the ledger must not depend on that promise |
| `quantity`                            | bigint, NOT NULL      | **Signed.** Direction lives in the sign, so one table covers in _and_ out and every report is a `SUM`                                                                                                                                                                                        |
| `balance_after`                       | bigint, NOT NULL      | The position's total at that instant. Makes the per-item statement a single scan instead of re-summing all history, and acts as a second independent record: if row N's `balance_after` ≠ row N−1's plus row N's quantity, something wrote out of order                                      |
| `entered_quantity` + `entered_uom_id` | bigint + uuid         | Someone typed **2 kg** against a base unit of grams, so you stored 2000. Keeping what they typed means the screen shows them their own number back, and if the conversion factor was wrong you can prove it and recompute. Without it the original input is unrecoverable                    |
| `created_at`                          | timestamptz, NOT NULL | Line-level time. The event time lives on the transaction                                                                                                                                                                                                                                     |

### `CHECK (quantity <> 0)`

Zero is not an event. A movement that changes nothing is either a bug or noise, and both are
better rejected than stored.

### The invariant that ties §4 and §6 together

```sql
-- Must return zero rows, forever.
SELECT p.id, p.quantity, COALESCE(SUM(m.quantity), 0) AS ledger_total
FROM stock_positions p
LEFT JOIN stock_movements m ON m.position_id = p.id AND m.org_id = p.org_id
GROUP BY p.id, p.quantity
HAVING COALESCE(SUM(m.quantity), 0) <> p.quantity;
```

If that ever returns a row, code is broken — and because the ledger is append-only, the position
is the one that is wrong. This is why `stock_positions` is a **projection**: it can be rebuilt,
and the rebuild is the same `SUM`.

Run it as a scheduled check, not only after incidents. Drift found a week late is a week of
decisions taken on a wrong number.

---

## The 1,000 resistors, end to end

| #          | transaction                     | movements                                                                                           | positions after           |
| ---------- | ------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------- |
| `STX-0001` | `receipt`, source `grn_line:88` | +1000 → BIN-QA / `unverified`                                                                       | QA: 1000                  |
| `STX-0002` | `putaway`, source `iqc_task:12` | −980 BIN-QA/`unverified`, +980 BIN-A01/`accepted`<br>−20 BIN-QA/`unverified`, +20 BIN-QA/`rejected` | A01: 980, QA-rejected: 20 |
| `STX-0003` | `issue`, project `PRJ-7`        | −150 → BIN-A01 / `accepted`                                                                         | A01: 830                  |

Three transactions, six movement lines, three positions. Every number on the shelf now has a
reason attached to it, and _"why is A01 at 830?"_ is a query, not a guess.

Note what STX-0002 shows: the two quality outcomes are **two balanced pairs**, not one line with
a note. The 20 rejected units stay in the building and stay visible — they are not subtracted
into nothing.

---

## What the ledger DDL still needs

Four gaps, in the order they will hurt:

**1. `stock_movements` is the weakest link on tenancy.** `org_id` is `NOT NULL` with **no
reference to `organizations`**, and there is no `UNIQUE (id, org_id)`. Every other table here
proves tenancy through composite FKs; the append-only table — the one you would rebuild
everything from — is the one that does not.

**2. Three grain columns on movements have no FK.** `bin_id`, `container_id` and `lot_id` are
constrained on `stock_positions` (§4) but not here, so a movement can name a bin belonging to
another org. Add the same composite FKs.

**3. `kind` and `reason` overlap, and `kind`'s values are undeclared.** The implemented schema has
a single enum — `stock_transaction_reason`, 17 values in
`src/shared/constants/constants.ts` — covering `grn_receipt`, `putaway`, `iqc_release`,
`iqc_reject`, `issue_to_project`, `adjustment_gain`/`_loss`, `cycle_count` and the rest. This DDL
splits that into `kind` (enum, values never given) plus `reason` (free text). Pick one: either
`kind` **is** that enum and `reason` stays free text for the explanation, or drop `kind`.

**4. `source_type` is `text` where the code has an enum.** `STOCK_SOURCE_KINDS` is
`grn_line`, `iqc_task`, `project`, `cycle_count`, `manual` — and `manual` is load-bearing: an
opening balance has no GRN, and the source must be **declared** rather than inferred from a NULL.
Free text lets a typo create a sixth source kind that no report will ever find.

---

## Enums these tables use

| Enum                       | Values                                                                                                                                    | Used by                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `material_item_type`       | `component`, `pcb`, `assembly`, `enclosure`, `mechanical`, `consumable`, `tool`, `service`                                                | `materials.item_type`                                                    |
| `material_tracking_method` | `none`, `batch`, `serial`                                                                                                                 | `materials.tracking_method`                                              |
| `material_status`          | `active`, `disabled`                                                                                                                      | `materials.status`, `material_packagings.status`                         |
| `stock_quality_state`      | `unverified`, `accepted`, `hold`, `rejected`                                                                                              | `stock_positions.quality_state`, `stock_movements.quality_state`         |
| `stock_transaction_kind`   | **values never declared** — see §6, "What the ledger DDL still needs" (3). The code's equivalent is `stock_transaction_reason`, 17 values | `stock_transactions.kind`                                                |
| `lot_status`               | `active`, `blocked`                                                                                                                       | **not in the DDL above** — see §3, "One thing this table cannot express" |
| `stock_source_kind`        | `grn_line`, `iqc_task`, `project`, `cycle_count`, `manual`                                                                                | **declared as `text`** in §5 — see §6, gap (4)                           |

Values are declared once in `src/shared/constants/constants.ts` and used by both the pgEnum and
the Zod schemas, so the two cannot drift apart.
