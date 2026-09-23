# 32 — Physical locations: Plant → Warehouse → Zone → Aisle → Rack → Shelf → Bin

**Status:** schemas written, migration not yet generated. Every table agreed below exists in
code — `org_code_sequences` (`src/db/schema/sequences.ts`), `plants` and `warehouses`
(`facilities.ts`), `zones` / `aisles` / `racks` / `shelves` / `bins` (`storage.ts`) — and the
whole set goes out as ONE migration once the feature layer that uses them is settled. No
routes, services or repositories yet.
**Scope:** the org's physical geography — where material actually sits — so that every
stock quantity, GRN line, IQC quarantine and pick can name a place instead of a string.
**Replaces:** `inventory_items.location` (free text: _"Where it physically sits: warehouse,
rack, bin. Free text; every org shelves differently"_). That column is the reason this
plan exists; it cannot be searched, validated, rolled up, or labelled.

---

## 1. The hierarchy, and what it is not

```
organization                     (tenant — already exists)
  └── plant                      physical site / factory. THE ROOT of this tree.
        └── warehouse            a building or stores area inside the site
              └── zone           storage area / type: raw store, WIP, quarantine, FG
                    └── aisle
                          └── rack         (bay)
                                └── shelf  (level)
                                      └── bin    ← THE ATOMIC STORAGE LOCATION
```

Stock is booked against a **bin**. Everything above a bin exists only to address it and to
roll numbers up.

### 1.1 Decisions already taken

1. **Plant is the root, not warehouse.** A plant is the physical site a warehouse sits
   inside, and it is what production, quality and statutory records belong to. Caveat: a
   3PL or shared warehouse has no plant of ours, so `plant_id` on `warehouses` is
   **nullable** and a warehouse may be a root of its own.

2. **Levels are skippable, but parentage is validated.** Real sites do not have every level
   — a floor-stacked bulk zone has no aisle/rack/shelf; a small stockroom is
   Warehouse → Bin. Forcing the full chain makes users invent dummy "Aisle 0 / Rack 0"
   rows. The rule is therefore: **a node's parent must be any level strictly above it in
   the chain**, not the level immediately above. A rack may hang off an aisle, a zone or a
   warehouse; it may never hang off a shelf, a bin or a plant.

3. **A tray is not a location — and it is out of scope.** A tray (also: reel, tote,
   magazine, pallet, JEDEC tray) _moves_: it sits in a bin today and on the SMT line
   tomorrow. Modelled as a fixed level below `bin` it breaks the moment it leaves the rack,
   so it would need its own table with a nullable `current_bin_id`. Nothing in this phase
   builds that: **trays are deferred entirely** (§5), and no counter kind, prefix or status
   for them exists in the constants. The bin is the bottom of the tree that ships.

4. **Warehouses nest.** A plant has many warehouses (receiving store, raw material, WIP,
   finished goods, scrap), and a warehouse may itself contain warehouses — a main store
   holding a raw-material store holding a bonded cage. So `warehouses` is a tree of its own
   via `parent_warehouse_id` (§3.2), not a flat list under the plant. The diagram above shows
   the *typical* depth, not a fixed one.

### 1.2 One table, or one per level? — one per level, reversing the earlier answer

This section first argued for **one** self-referencing `locations` table with a `level` enum,
on the grounds that a table per level means a feature module per level and a five-way `UNION`
for "what is inside this warehouse". That was decided against once the fields were actually
listed, because the premise — that the levels are _near-identical_ — turned out to be false.

The levels carry genuinely different attributes. A zone has an ESD classification, a
temperature band and a humidity ceiling; a rack has a load rating; a shelf has a level number
and a height off the floor; a bin has internal dimensions and a mixed-parts policy. In one
table each of those is a nullable column that means something for a fifth of the rows — or an
unvalidated `jsonb` blob — and nothing in the database stops a bin being given a temperature
band or a zone a load rating. Split per level, every column applies to every row in its table,
and every legal parentage is a real foreign key: _a bin cannot contain a bin_ stops being a
service rule and becomes something the schema cannot express.

The recursive-table argument does not apply either. A single self-referencing table earns its
keep when the depth is **unbounded** (Odoo's `stock.location`, where a location may nest
arbitrarily). This hierarchy is fixed at five levels by the physical world.

The cost is paid honestly, not hidden:

- Skippable levels (rule 2) become **one nullable FK per legal ancestor** on the narrower
  levels — `bins` carries `shelf_id`, `rack_id`, `aisle_id`, `zone_id` — plus a
  `num_nonnulls(...) <= 1` check so exactly one of them, or none, is set.
- "Everything inside warehouse X" is a five-way `UNION`. Mitigated by `warehouse_id NOT NULL`
  on all five tables, so each arm is one indexed read rather than a recursive walk.
- Five sets of CRUD instead of one.

`plants` stays a table of its own for the original reason: it is not a shelf. It carries an
address and a timezone and it is what documents (GRN, PO ship-to, production order) point at.
Plant is the boundary between "company geography" and "storage geography".

---

## 2. `plants`

One row per physical site the org operates.

### 2.1 The plant code is generated, not typed

Every level of this tree needs a short human code — it goes on labels and on scanner screens,
and it is unique per org, so it identifies its row on its own (§4.3). Those codes are
**allocated by the server from a per-org counter**, never supplied by the caller, for the same
reason
`inventory_items.internal_part_number` is: a code the user must invent is a code that
blocks an automatic create (a plant provisioned during onboarding, a bin created by an
import), and one the user can edit is not trustworthy as the thing printed on a label.

The code is stored twice, the same raw/key split `inventory_items` uses for its part
numbers: `plant_code` keeps the code as printed, and `plant_code_key` holds
`normalize(plant_code)` (trim + lowercase) and carries the uniqueness. Nothing can collide
while the counter only moves forward — the key is the backstop for a counter rewound by a
restore, and it is the shape a per-org prefix change needs, since two prefixes differing
only in case must not be able to mint the same code twice.

**One counter table serves the whole tree**, keyed by `(org_id, kind)`, so plants,
warehouses and each of the five storage levels don't grow a counter table apiece — one row
per kind per org instead:

```ts
// Per-org, per-kind counters behind generated codes (PLT-001, WH-002, BIN-000417…).
//
// Org-scoped on purpose, and deliberately NOT a row in `number_sequences`: that table is
// global because the platform is the sole issuer of documents, whereas every org numbers
// its own sites and shelves starting at 1, with no relation to anyone else's.
//
// Generalized over `kind` where inventory_part_number_sequences was not: that one predates
// this table and stays as it is — a second counter for the same purpose is cheaper than a
// data migration of live part numbers.
export const orgCodeSequences = pgTable(
  'org_code_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // 'plant' | 'warehouse' | 'zone' | 'aisle' | 'rack' | 'shelf' | 'bin' — one series per level
    kind: orgCodeSequenceKind('kind').notNull(),
    // Last value handed out; allocation bumps then returns, so codes start at 1.
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    // Per-org so an org that wants its own scheme ('ACME-PL-') can have one without a
    // migration. Set on first allocation and left alone afterwards.
    prefix: text('prefix').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.kind] })],
);
```

Allocation is a single upsert that both creates the series on first use and bumps it under
a row lock, and it runs **inside the transaction that inserts the plant** — so a rollback
releases the code and the series stays gap-free. Same mechanics as
`inventory.repository.ts`.

### 2.2 Fields

| Column                      | Type                   | Null | Why it exists                                                                                                                                                                                               |
| --------------------------- | ---------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid PK                | no   | Surrogate key; every document points here, so it must never change.                                                                                                                                          |
| `org_id`                    | uuid FK orgs           | no   | The tenant. Every read is scoped by it (§4 of CLAUDE.md).                                                                                                                                                    |
| `plant_code`                | text                   | no   | The generated human code — `PLT-001` — printed on labels and documents and embedded in the codes of everything beneath it. Server-allocated per §2.1; no endpoint accepts or edits it. Kept raw, for display.  |
| `plant_code_key`            | text                   | no   | `normalize(plant_code)` (trim + lowercase). Carries the uniqueness, so case or padding can never register the same site twice — same raw/key split as `inventory_items.internal_part_number_key`.               |
| `name`                      | text                   | no   | Human label — "Bengaluru SMT Plant". The only identity field the user actually supplies.                                                                                                                      |
| `address_id`                | uuid FK addresses      | yes  | Where the site physically is, reusing `addresses` instead of copying seven address columns. Also the natural **ship-to** for an inbound PO: material is delivered to a plant, not to an org. Needs `'plant'` added to `ADDRESS_TYPES`. `set null` on delete — losing the address must not delete the plant. |
| `timezone`                  | text                   | yes  | IANA name (`Asia/Kolkata`). Shift boundaries, receiving cut-offs and "today's GRNs" are local-time questions, and a multi-site org spans zones. Null = fall back to the org default.                          |
| `manager_membership_id`     | uuid FK memberships    | yes  | The plant manager — the person accountable for the site, and the addressee for its escalations (a GRN stuck at the gate, a quarantine awaiting disposition). A **membership**, not a name or an email: it has to be a real, current member of this org so permission checks and notifications resolve against the same identity the rest of the system uses, and so a person who leaves the org stops receiving a plant's alerts. Nullable — a site is often created during setup before anyone is assigned to run it. `set null` on delete. |
| `status`                    | enum `plant_status`    | no   | Lifecycle, default `active`. An enum rather than a boolean because a site's state is not binary — commissioning, mothballed, closed and the rest are real states this will have to carry, and each is a one-line enum addition instead of a second boolean. Sites are **never deleted**: GRNs, stock and audit rows reference them forever. |
| `created_by_membership_id`  | uuid FK memberships    | yes  | Who added it. `set null`, so a departed member doesn't take the plant with them.                                                                                                                              |
| `created_at` / `updated_at` | timestamptz            | no   | House standard.                                                                                                                                                                                              |

`PLANT_STATUSES = ['active', 'disabled'] as const` in `shared/constants/constants.ts`,
surfaced as `pgEnum('plant_status', PLANT_STATUSES)` in `db/schema/enums.ts` so the DB enum
and the TS union cannot drift. **What `disabled` means operationally has to be decided
before the first repository query is written:** either it hides the plant from pickers but
leaves its stock readable (my assumption), or it blocks all movement in and out. The second
is a rule services must enforce, not just a filter.

### 2.3 Constraints and indexes

| Name                    | Kind                         | Why                                                                                                                                                                                                                                       |
| ----------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uq_plants_org_code`    | unique (org_id, plant_code_key) | One code names exactly one site within an org. On the normalized key, not the raw text, so case and padding cannot register the same code twice.                                                                                         |
| `uq_plants_id_org`      | unique (id, org_id)          | Redundant as a key, and that is the point: `warehouses` keeps its own `org_id` and points a **composite** FK at this pair, so a warehouse cannot claim an owner its plant does not have. Same trick as `uq_inventory_items_id_org`.         |
| `idx_plants_org_status` | index (org_id, status)       | The picker query: this org's live sites.                                                                                                                                                                                                   |
| `idx_plants_manager`    | index (manager_membership_id) | "Which sites does this person run" — the manager's own dashboard, and the check that runs when a membership is deactivated.                                                                                                                |

**The manager must be validated in the service, not by the FK.** A plain FK to
`memberships` only proves the row exists — it cannot prove it belongs to *this* org, so
without a check a caller could pin another tenant's member to their plant. The create/update
service therefore loads the membership scoped by `org_id` and rejects it otherwise (the same
kind of check the last-super-admin rule makes). A composite `(id, org_id)` FK is only
available if `memberships` grows a matching unique key — it has
`memberships_user_org_portal_uq` but no unique on `(id, org_id)` — so until then this is a
service rule.

One wrinkle to settle with it: a membership is `(user, org, portal_type)`, so a person whose
company both buys and sells has **two** membership rows. Nominating a plant manager means
nominating one of them. Plants are org-scoped facts (like `inventory_items`, which is
mounted on both portal trees), so the rule should be "any membership in this org, either
face" — but the UI should then show the person, not the face, or the same manager will look
like two different people.

### 2.4 Drizzle

```ts
// src/db/schema/facilities.ts
export const plants = pgTable(
  'plants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // The site's human code (PLT-001), GENERATED by the server from the org's counter in
    // the same transaction that inserts this row — see §2.1. Nothing accepts or edits it,
    // which is what makes it trustworthy as the label on a gate and the prefix of every
    // bin code beneath it.
    plantCode: text('plant_code').notNull(),
    // normalize(plantCode) — trim + lowercase — and the half of the code that carries the
    // uniqueness. See uq_plants_org_code.
    plantCodeKey: text('plant_code_key').notNull(),
    name: text('name').notNull(),

    // Where the site is. Reuses `addresses` rather than copying its columns, which also
    // makes the plant usable as an inbound PO's ship-to.
    addressId: uuid('address_id').references(() => addresses.id, { onDelete: 'set null' }),
    // IANA zone. Shift cut-offs and "today's receipts" are local-time questions, and a
    // multi-site org spans zones. Null = fall back to the org default.
    timezone: text('timezone'),

    // Who runs the site, and who its escalations address. A membership rather than a name,
    // so permissions and notifications resolve against the same identity as everything
    // else, and a departure ends the alerts. The FK proves the row exists but NOT that it
    // belongs to this org — the service enforces that (see §2.3).
    managerMembershipId: uuid('manager_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),

    // Lifecycle, not a delete flag: stock, GRNs and audit rows reference a plant forever,
    // so a site is retired by moving this state, never removed.
    status: plantStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_plants_org_code').on(t.orgId, t.plantCodeKey),
    // The composite-FK target for warehouses — see uq_inventory_items_id_org.
    unique('uq_plants_id_org').on(t.id, t.orgId),
    index('idx_plants_org_status').on(t.orgId, t.status),
    index('idx_plants_manager').on(t.managerMembershipId),
  ],
);

export type PlantRow = typeof plants.$inferSelect;
```

### 2.5 Deliberately NOT columns

- **A user-supplied `code` / `code_key`.** Superseded by the generated `plant_code` (§2.1).
  If an org later wants its own scheme, that is the `prefix` on its counter row, not a
  free-text field on every plant.
- **`billing_profile_id`.** Dropped by decision: the plant does not carry its own tax
  identity in this system. Worth recording what that costs, so it isn't rediscovered the
  hard way — tax registration is **state-wise** in India, so when two plants in two states
  need different GSTINs on a document, or a stock transfer between them has to be treated
  as a taxable supply, that registration has to come from somewhere. The seam is a nullable
  FK added here later; nothing about today's shape blocks it.
- **`is_default`.** Dropped by decision. A single-site org therefore has no "the plant" the
  server can assume, so any form that needs one either asks or falls back to "the org's
  only active plant" in the service.
- **A `plant_assignments` table.** One `manager_membership_id` column is right while a site
  has exactly one accountable person. The moment it needs a store keeper, a QA lead and a
  shift in-charge as well, that is a `plant_assignments (plant_id, membership_id, role)`
  table — not four more columns on `plants`. Noting the seam so the first extra role doesn't
  get bolted on as `qa_membership_id`.
- **Plant kind / category** (manufacturing vs distribution vs hybrid). Nothing branches on
  it yet, and it is derivable once production lines exist: a site with lines manufactures.
- **Contact name / phone.** `addresses` already carries `contact_name` and `contact_phone`;
  a second copy on the plant is a second thing to keep in sync.
- **Capacity / area / cost centre / ERP code.** Reporting and integration fields with no
  consumer in this system. When one appears, it earns a column then — or a `details` jsonb
  if several arrive at once.

---

## 3. `warehouses`

One row per building or stores area that holds material. A warehouse normally sits inside a
plant; it does not have to.

### 3.1 Why `plant_id` is nullable, and how the tenant stays honest

A 3PL warehouse, a bonded customs warehouse or a rented offsite store belongs to no plant of
ours, so `plant_id` is nullable and such a warehouse is a root in its own right. That
nullability is also what makes the composite FK safe to use: `warehouses` keeps its own
`org_id` and points `(plant_id, org_id)` at `plants (id, org_id)`, and because Postgres
foreign keys default to **MATCH SIMPLE**, the constraint is simply not checked when
`plant_id` is NULL. So the pair is enforced for every plant-owned warehouse — one cannot
claim a plant belonging to another tenant — while a plantless warehouse still inserts.

`org_id` is therefore NOT NULL and never derived at read time: it is the column every
tenant-scoped query filters on, and the composite FK is what keeps the copy truthful rather
than merely conventional (the same reasoning as `inventory_item_packagings.org_id`).

### 3.2 Fields

| Column                      | Type                          | Null | Why it exists                                                                                                                                                                                                                                       |
| --------------------------- | ----------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid PK                       | no   | Surrogate key; the storage levels, stock and GRNs point here.                                                                                                                                                                                                  |
| `org_id`                    | uuid FK orgs                  | no   | The tenant, and half of the composite FK above.                                                                                                                                                                                                      |
| `plant_id`                  | uuid → plants                 | yes  | The site this building stands in. NULL = a warehouse with no plant of ours (3PL, offsite, bonded) — see §3.1.                                                                                                                                         |
| `parent_warehouse_id`       | uuid → warehouses             | yes  | The warehouse this one sits inside, so warehouses **nest**: a main store containing a raw-material store containing a bonded cage. NULL = a top-level warehouse under its plant. Self-referencing and composite-keyed like every other link here (§3.3), with the rules nesting forces into the service in §3.5. |
| `warehouse_code`            | text                          | no   | Generated human code — `WH-001` — allocated from `org_code_sequences` (`kind = 'warehouse'`) in the inserting transaction, exactly like the plant code. Per **org**, not per plant: a code that is unique only within a plant makes every scan ambiguous the moment it is read without its plant. |
| `warehouse_code_key`        | text                          | no   | `normalize(warehouse_code)`; carries the uniqueness. Same raw/key split as the plant.                                                                                                                                                                  |
| `name`                      | text                          | no   | Human label — "Main Stores", "Bonded WH — Chennai". The field the user actually supplies.                                                                                                                                                              |
| `address_id`                | uuid FK addresses             | yes  | Its own address, for a warehouse that is not at its plant's gate. NULL = inherits the plant's address, which is the common case; an offsite or 3PL warehouse (which has no plant to inherit from) is exactly when this must be set. |
| `manager_membership_id`     | uuid FK memberships           | yes  | The stores in-charge — accountable for what is in the building, and the addressee for its escalations. Same rule and same caveat as the plant manager: the FK cannot prove the membership belongs to this org, so the service must (§2.3).              |
| `status`                    | enum `warehouse_status`       | no   | `active` \| `disabled`, default `active`. Deactivated, never deleted: stock and GRN history reference a warehouse forever. A **separate** enum from `plant_status` on purpose — the two lifecycles will diverge (a plant may one day be `commissioning`, which means nothing for a building) and sharing one type would force every plant state onto warehouses. |
| `created_by_membership_id`  | uuid FK memberships           | yes  | Who added it. `set null` on delete.                                                                                                                                                                                                                  |
| `created_at` / `updated_at` | timestamptz                   | no   | House standard.                                                                                                                                                                                                                                      |

New constant in `shared/constants/constants.ts`, surfaced as a pg enum in
`db/schema/enums.ts` so the DB enum and the TS union cannot drift:

```ts
export const WAREHOUSE_STATUSES = ['active', 'disabled'] as const;
```

### 3.3 Constraints and indexes

| Name                       | Kind                                                  | Why                                                                                                                                                                                       |
| -------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warehouses_plant_fk`      | FK (plant_id, org_id) → plants (id, org_id), NO ACTION | Composite, so a warehouse cannot be attached to another tenant's plant; not checked when `plant_id` is NULL (§3.1). Not `cascade`: a plant is retired by `status`, never deleted, and if one ever is, blocking is right — silently deleting a building's worth of stock records is not. **NO ACTION rather than RESTRICT**, deliberately: both refuse to orphan a warehouse, but RESTRICT is checked immediately, so it would fire midway through the cascade that deleting an _organization_ starts (plants and warehouses are both cascade children of `organizations`, and the order Postgres picks is not ours to choose). NO ACTION defers to the end of the statement, by which point the referencing rows are gone too. |
| `warehouses_parent_fk`     | FK (parent_warehouse_id, org_id) → warehouses (id, org_id), NO ACTION | Self-referencing and composite, so a warehouse cannot be nested under another tenant's warehouse; not checked when the parent is NULL. NO ACTION for both reasons above: a parent cannot be deleted out from under its children, and an org-level cascade still succeeds. |
| `warehouses_no_self_parent_chk` | check (parent_warehouse_id <> id)                | The only part of acyclicity a relational database can enforce — a row cannot be its own parent. Longer cycles (A → B → A) are a service check; see below.                                     |
| `uq_warehouses_org_code`   | unique (org_id, warehouse_code_key)                   | One code names exactly one warehouse in the org. On the normalized key, so case and padding cannot mint a duplicate.                                                                        |
| `uq_warehouses_id_org`     | unique (id, org_id)                                   | The composite-FK target for all five storage tables, each of which keeps its own `org_id` — the same trick this table uses against `plants`.                                                                    |
| `idx_warehouses_org_status`| index (org_id, status)                                | The picker: this org's live warehouses.                                                                                                                                                    |
| `idx_warehouses_plant`     | index (plant_id)                                      | "What is inside this plant" — the tree view, and the check before retiring a plant.                                                                                                        |
| `idx_warehouses_manager`   | index (manager_membership_id)                         | The manager's own dashboard, and the sweep when a membership is deactivated.                                                                                                               |

### 3.4 Drizzle

```ts
// src/db/schema/facilities.ts (continues)
export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Denormalized so every tenant-scoped read stays single-table; the composite FK below
    // is what keeps the copy honest.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // NULL on purpose: a 3PL, bonded or offsite warehouse belongs to no plant of ours, and
    // MATCH SIMPLE means the composite FK below simply isn't checked in that case.
    plantId: uuid('plant_id'),
    // Warehouses nest: a main store holds a raw-material store holds a bonded cage. NULL is
    // a top-level warehouse under its plant. The database can stop a row parenting itself
    // (see the check below) but NOT a longer cycle — that is a service walk, per §3.5.
    parentWarehouseId: uuid('parent_warehouse_id'),

    // Generated from org_code_sequences (kind = 'warehouse') inside the inserting
    // transaction, so a rollback releases the code. Unique per ORG, not per plant — a code
    // that only holds within a plant is ambiguous the moment it is scanned on its own.
    warehouseCode: text('warehouse_code').notNull(),
    warehouseCodeKey: text('warehouse_code_key').notNull(),
    name: text('name').notNull(),

    // Its own address only when it is not at its plant's gate; NULL inherits the plant's.
    addressId: uuid('address_id').references(() => addresses.id, { onDelete: 'set null' }),
    // The stores in-charge. Tenancy of this membership is a SERVICE check — see §2.3.
    managerMembershipId: uuid('manager_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),

    // Lifecycle, not a delete flag: stock and GRN history reference a warehouse forever.
    status: warehouseStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite: matching (plant_id, org_id) against the plant's unique (id, org_id) is
    // what makes the denormalized org_id unfalsifiable. Restrict, because a plant is
    // retired by status and never deleted.
    foreignKey({
      columns: [t.plantId, t.orgId],
      foreignColumns: [plants.id, plants.orgId],
      name: 'warehouses_plant_fk',
    }).onDelete('restrict'),
    // The nesting link, composite for the same reason as the plant link: a warehouse cannot
    // be parented to another tenant's warehouse. Restrict, so a parent with children cannot
    // vanish and orphan a subtree.
    foreignKey({
      columns: [t.parentWarehouseId, t.orgId],
      foreignColumns: [t.id, t.orgId],
      name: 'warehouses_parent_fk',
    }).onDelete('restrict'),
    // The one piece of acyclicity a relational database can actually enforce. Longer cycles
    // are a service check (§3.5).
    check('warehouses_no_self_parent_chk', sql`${t.parentWarehouseId} <> ${t.id}`),
    unique('uq_warehouses_org_code').on(t.orgId, t.warehouseCodeKey),
    // The composite-FK target for the storage tree beneath this table.
    unique('uq_warehouses_id_org').on(t.id, t.orgId),
    index('idx_warehouses_org_status').on(t.orgId, t.status),
    index('idx_warehouses_plant').on(t.plantId),
    // "What is inside this warehouse" — the tree view, and the check before retiring one.
    index('idx_warehouses_parent').on(t.parentWarehouseId),
    index('idx_warehouses_manager').on(t.managerMembershipId),
  ],
);

export type WarehouseRow = typeof warehouses.$inferSelect;
```

### 3.5 What nesting forces into the service layer

A self-referencing tree buys flexibility and hands the database four rules it cannot keep. All
four belong in `warehouse.service.ts`, and none of them is optional:

1. **No cycles.** The check constraint stops `A → A`; nothing stops `A → B → A`, which a
   reparenting edit can create from two individually-valid states. Before setting a parent, walk
   the proposed parent's ancestors (recursive CTE) and reject if this row is among them. A cycle
   here is not a bad row — it is an infinite loop in every tree query that follows.
2. **A child cannot outrank its plant.** If the parent belongs to plant P, the child must too,
   and a plantless parent cannot have a plant-owned child. The composite FK proves the tenant,
   not the site, so the service copies `plant_id` from the parent rather than trusting the
   caller — otherwise a subtree can straddle two sites and "everything in plant P" silently
   misses stock.
3. **Retiring a parent has to mean something.** Setting a warehouse to `disabled` does not touch
   its children, so either the service cascades the status down the subtree, or it refuses while
   active children exist. Leaving it undefined gives you a disabled building full of active
   stores. This is the same unanswered question as `disabled` in §2.2, now with a subtree
   attached to it.
4. **Depth needs a ceiling.** Nothing stops a hundred-deep chain, and every tree read then pays
   for it. Pick a limit the UI can render (four or five levels under the warehouse is already
   more than the Plant→Bin chain needs) and enforce it on create.

### 3.6 Deliberately NOT columns

Three columns were drafted here and **dropped by decision**. What each was going to carry is
recorded so the need isn't rediscovered from a bug:

- **`ownership_type`** (`owned` / `leased` / `third_party`). Consequence: nothing states who
  operates a building. A NULL `plant_id` is a weak proxy at best — a 3PL can run a store
  inside our own plant's fence — so questions like "who answers for this discrepancy" and
  "is this storage billable to us" have no column to read. The seam is this enum added later;
  nothing about today's shape blocks it.
- **`is_bonded`**. Consequence: the system cannot tell that material is sitting under customs
  bond, where duty is deferred and **nothing may be issued until it is cleared**. If bonded
  stock is ever held, that rule has to live somewhere — a flag here, or a separate customs
  module — because no issue path can infer it.
- **`bin_tracking_required`**. Consequence: there is no per-warehouse switch forcing a
  movement to name a bin, so how precisely stock is located becomes a habit rather than a
  rule. Taken up in §4.4, where the storage grid assumes the strict answer instead: **stock
  names a bin, always**, and a warehouse with no shelving is given one default bin at
  creation. Precision is then fixed by the schema rather than by a per-warehouse switch.

The rest were never drafted:

- **`timezone`.** Inherited from the plant; a building does not keep different hours from
  the site it stands in. A plantless 3PL warehouse is the only case with nobody to inherit
  from, and it can fall back to the org default until that actually bites.
- **Capacity / floor area / temperature range.** No consumer in this system yet. Cold-chain
  or ESD constraints, when they arrive, belong on the zone (that is the area that is
  actually controlled) rather than here.
- **`is_default`.** Consistent with the plant decision — a service picks "the org's only
  active warehouse" when it needs to guess, rather than a stored flag to keep in sync.

## 4. The storage grid: `zones`, `aisles`, `racks`, `shelves`, `bins`

Five tables, one per level, in `src/db/schema/storage.ts`. The reasoning for five rather than
one is §1.2. Of the two questions that used to block this section, "where does the warehouse
tree stop" is answered immediately below and "may stock reference a non-bin location" in §4.4.

**Where the warehouse tree stops and this one starts.** `warehouses` nests among *buildings and
stores areas* — a main store containing a raw-material store containing a bonded cage — and
stops there. Everything that is shelving rather than architecture lives in the five tables
below. The alternative (extend `warehouses` all the way down, Odoo-style, so a bin is a
`warehouses` row) was rejected for the §1.2 reason: nothing would then stop a shelf row being
given an address, a manager or a plant.

### 4.1 The shape every level shares

| Column                      | Type                            | Null | Why it exists                                                                                                                                                                    |
| --------------------------- | ------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | uuid PK                         | no   | Surrogate key; children and (for `bins`) stock point here.                                                                                                                        |
| `org_id`                    | uuid FK orgs, `cascade`         | no   | The tenant. Denormalized so every scoped read is single-table, and kept honest by pairing it into every FK below.                                                                  |
| `warehouse_id`              | uuid → warehouses               | **no** | The building. The one ancestor that always exists, which is what keeps "everything in this warehouse" a single indexed read per level instead of a recursive walk.              |
| _ancestor FKs_              | uuid, one per legal ancestor    | yes  | `aisles`: `zone_id`. `racks`: `aisle_id`, `zone_id`. `shelves`: `rack_id`, `aisle_id`, `zone_id`. `bins`: `shelf_id`, `rack_id`, `aisle_id`, `zone_id`. All null = hangs straight off the warehouse. |
| `<level>_code`              | text                            | no   | Generated from this level's own counter (`ZN-001`, `AI-004`, `RK-012`, `SH-003`, `BIN-000412`) inside the inserting transaction. One series per level, so a label's prefix says what kind of thing it names. |
| `<level>_code_key`          | text                            | no   | `normalize(<level>_code)`; carries the uniqueness. Same raw/key split as plants and warehouses.                                                                                   |
| `name`                      | text                            | no   | Human label — the field the user actually supplies.                                                                                                                              |
| `status`                    | enum `storage_location_status`  | no   | `active` \| `disabled`, default `active`. **One enum shared by all five**, unlike plants and warehouses: a crushed rack and a walled-off bin retire for the same reason and in the same way, and none of the five will grow a `commissioning` state. |
| `created_by_membership_id`  | uuid FK memberships             | yes  | Who added it. `set null` on delete.                                                                                                                                               |
| `created_at` / `updated_at` | timestamptz                     | no   | House standard.                                                                                                                                                                   |

Per level, the constraints are mechanical: `<level>s_warehouse_fk` and one FK per ancestor
(all composite with `org_id`, all NO ACTION for the §3.3 cascade reason), a
`<level>s_one_parent_chk` check `num_nonnulls(...) <= 1` wherever there is more than one
ancestor column, `uq_<level>s_org_code` on `(org_id, <level>_code_key)`, `uq_<level>s_id_org`
on `(id, org_id)` as the composite-FK target for its children, an
`idx_<level>s_warehouse_status` on `(warehouse_id, status)`, and one index per ancestor column
so "what is inside this zone" and the check-before-retiring stay cheap.

`zones` is the exception: nothing sits above it inside a building, so it has no ancestor
columns and no parent check.

### 4.2 What each level carries that the others do not

This is the whole justification for five tables, so it is worth stating plainly.

| Level     | Level-specific columns                                                                     | Why there and not elsewhere                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zones`   | `is_esd_protected`, `min_temperature_c`, `max_temperature_c`, `max_relative_humidity_percent` | The **environment** is a property of the area, which is what is actually controlled. A moisture- or static-sensitive part put away outside an EPA is a quality event, so put-away has to be able to ask the location. Both ends of the band are stored, not a single "controlled" flag, because the number is what an audit asks for. A `zones_temperature_band_chk` catches a band entered backwards, and tolerates an open-ended one ("keep above 15°C"). |
| `aisles`  | `traversal_sequence`                                                                       | The aisle exists for **navigation**: nothing is booked to it, but the order a picker walks aisles is what makes a pick list a route. Sorting by code gives alphabetical order, which is not the order the aisles physically run. Sparse values (10, 20, 30…) so an aisle can be inserted between two others. |
| `racks`   | `max_load_kg`                                                                              | The **load rating** is a property of the steel, not of the shelf plate or the bin on it. A safety limit, which is why it is a column and not a note: it is what a put-away can refuse against once weights are tracked. |
| `shelves` | `level_number`, `height_from_floor_mm`, `max_load_kg`                                      | A shelf is a **position in a rack**: "the third level" has to be answerable without parsing a code, and how high the plate is decides whether a heavy reel may go there. Millimetres as integers — the grid is measured with a tape, and integers keep sorting exact. |
| `bins`    | `length_mm`, `width_mm`, `height_mm`, `allows_mixed_items`                                 | Dimensions answer "will this reel fit" before a picker walks there. `allows_mixed_items` defaults to **false** because a single-part bin is what makes a blind cycle count meaningful and a mispick unlikely; mixing is a deliberate choice for bulk consumables. The rule itself is enforced on put-away — the database cannot see what is already in the bin. |

### 4.3 No stored full path

The original sketch here proposed a denormalized composite code
(`PLT-001-WH-002-Z1-A03-R05-S2-B14`) to make a location scannable. Not built, deliberately: it
duplicates the tree into a string that goes stale the moment anything is reparented, and it is
unnecessary — each level's code is already unique **per org**, so `BIN-000412` identifies one
bin on its own and the readable path is a join away. A display path belongs in a DTO, computed,
not in a column that can disagree with the foreign keys.

### 4.4 Stock names a bin (assumed by this schema, still to be signed off)

The `bin_tracking_required` flag was dropped from `warehouses` (§3.6), which leaves the
precision question to this tree, and the schema as written assumes the strict answer: **a stock
quantity references a bin, never a zone or a rack.** That is what `uq_bins_id_org` exists for —
a stock row will name `(bin_id, org_id)` so it cannot be booked into another tenant's bin.

The consequence to accept with it: a warehouse with no grid at all still needs somewhere to
book to, so **creating a warehouse must create one default bin for it** (`BIN-…`, hanging
straight off the warehouse). Without that, a small stockroom cannot receive anything until
someone builds shelving in the UI. The alternative — let stock point at any level — was
rejected because nothing would then prevent material being booked to "somewhere in the
building", which is the free-text problem this doc exists to end.

**Signed off in `docs/35-global-inventory-plan.md`** (D4): `stock_positions.bin_id` is NOT NULL,
and the default-bin consequence is carried there as `bins.is_system_default`, created inside the
warehouse-creation transaction.

### 4.5 Still open: the functional vocabulary

Whether a zone carries a **function** (`receiving`, `raw_store`, `wip`, `quality_hold`,
`finished_goods`, `dispatch`, `scrap`) is not decided, and no column for it was written. It is
the same fork as the `warehouse_type` enum that was added and then removed as "not clear yet",
and it matters beyond naming: material in a quarantine or scrap area must be **unissuable**,
which is a service rule on every issue path (doc 30's quarantine requirement) — the same class
of rule as `disabled` in §2.2. Adding it later is one nullable enum column and a backfill;
guessing it now and being wrong is a vocabulary every issue path has already branched on.

Answered **narrowly** in `docs/35-global-inventory-plan.md` §5.3: a nullable `bins.purpose` as a
putaway routing hint only. Issuability is never inferred from it — that comes from
`stock_positions.quality_state`. The wider zone-function question this section raises stays open.

### 4.6 What the grid hands to the service layer

The database enforces tenancy, at-most-one-parent, and that every referenced ancestor exists.
It cannot enforce these, so they are service rules on create and on reparent:

1. **An ancestor must be in the same warehouse.** A rack may name an aisle, but nothing stops
   it naming an aisle in another building of the same org. `warehouse_id` must match the
   parent's.
2. **An ancestor must be a strictly wider level** (§1.1(2)). Guaranteed structurally here —
   `bins.rack_id` can only point at `racks` — so this rule costs nothing now; it is recorded
   because it is the reason the columns are shaped this way.
3. **Retiring a parent must define what happens to its subtree.** Disabling a zone with live
   bins under it either cascades, blocks, or silently leaves reachable bins under an unusable
   zone. Unanswered, exactly as for `warehouses` (§3.5) and plants (§2.2).
4. **Codes are allocated inside the inserting transaction**, from `org_code_sequences` under a
   row lock, so a rollback releases the number and the series stays gap-free.

## 5. Handling units (trays, reels, totes, pallets) — deferred

Not in this phase, by decision (§1.1(3)). A tray moves — bin today, SMT line tomorrow — so it
is a movable carrier with a nullable `current_bin_id`, not a sixth level of the grid. Nothing
for it exists yet: no table, and no `tray` counter kind, prefix or status in the constants.
Until it is built, a tray is whatever the bin it sits in says it is.

Designed in `docs/35-global-inventory-plan.md` §4.7 as `containers`, with the `container` counter
kind and prefix it notes are missing.

## 6. Migration of `inventory_items.location`

Answered in `docs/35-global-inventory-plan.md` (D1, D2): there are no balances worth preserving, so
the four `inventory_*` tables are dropped rather than migrated and the free-text `location` is
discarded rather than parsed. Location afterwards is `stock_positions.bin_id`.
