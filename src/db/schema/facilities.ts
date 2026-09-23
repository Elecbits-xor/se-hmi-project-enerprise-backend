import {
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { addresses } from './addresses.js';
import { plantStatus, warehouseStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * An org's physical geography: the sites it operates and the buildings inside them. The
 * storage grid within a warehouse (zone → aisle → rack → shelf → bin) and the movable
 * carriers that travel between them (trays, reels, totes) land in later tables; this file
 * holds the two levels that are facts about the COMPANY rather than about shelving.
 *
 * ORG-scoped, not portal-scoped, like `inventory_items`: a plant is a plant whether the org
 * is buying or selling that day, so one table serves both faces and nothing here reads
 * `portal_type`.
 *
 * Neither table is ever deleted. Stock, GRNs and audit rows point at a facility forever, so
 * `status` is the only retirement mechanism — see PLANT_STATUSES.
 *
 * See docs/32 for the full design — including warehouse nesting (§3.5), which is worked out
 * there but deliberately absent from this file until it is settled.
 */

/**
 * plants — one row per physical site the org operates. The root of the geography: a
 * warehouse normally stands inside a plant, and production and quality records belong to
 * one.
 *
 * `plant_code` is GENERATED, never supplied: allocated from the org's `plant` counter in
 * `org_code_sequences` in the same transaction that inserts this row. A code the user must
 * invent is a code that blocks an automatic create (a site provisioned during onboarding),
 * and one the user can edit is not trustworthy as the label on a gate — the same reasoning
 * as `inventory_items.internal_part_number`.
 */
export const plants = pgTable(
  'plants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // Kept raw, for display and printing: PLT-001.
    plantCode: text('plant_code').notNull(),
    // normalize(plantCode) — trim + lowercase — and the half that carries the uniqueness.
    // Nothing can collide while the counter only moves forward; this is the backstop for a
    // counter rewound by a restore, and the shape a per-org prefix change needs.
    plantCodeKey: text('plant_code_key').notNull(),
    // The only identity field the user actually supplies.
    name: text('name').notNull(),

    // Where the site is. Reuses `addresses` rather than copying its columns, which also makes
    // the plant usable as an inbound PO's ship-to — material is delivered to a site, not to an
    // org. `set null`, because losing an address must never delete the plant.
    addressId: uuid('address_id').references(() => addresses.id, {
      onDelete: 'set null',
    }),
    // IANA zone ('Asia/Kolkata'). Shift cut-offs and "today's receipts" are local-time
    // questions and a multi-site org spans zones. Null = fall back to the org default.
    timezone: text('timezone'),

    // Who runs the site, and who its escalations address. A membership rather than a name, so
    // permissions and notifications resolve against the same identity as the rest of the
    // system and a departure ends the alerts. The FK proves the row exists but NOT that it
    // belongs to this org — the service enforces that (docs/32 §2.3).
    managerMembershipId: uuid('manager_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),

    /**
     * Free text about the site itself — "gate 2 only, no trailers", "shuts for Diwali week".
     * The operating detail that decides how somebody deals with this place and fits in no
     * column: a field per such fact would be a schema that grows with every site's quirks.
     *
     * Deliberately NOT indexed or searched. It is read by a person looking at one site, so
     * making it searchable would invite it to be used as structured data it cannot be.
     */
    note: text('note'),

    status: plantStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One code names exactly one site within an org. On the normalized key, not the raw text,
    // so case and padding cannot register the same code twice.
    unique('uq_plants_org_code').on(t.orgId, t.plantCodeKey),
    // Redundant as a key — `id` is unique on its own — and that is the point: `warehouses`
    // keeps its own copy of org_id and points a COMPOSITE FK at this pair, so a warehouse
    // cannot claim an owner its plant does not have. Same trick as uq_inventory_items_id_org.
    unique('uq_plants_id_org').on(t.id, t.orgId),
    // The picker: this org's live sites.
    index('idx_plants_org_status').on(t.orgId, t.status),
    // "Which sites does this person run" — the manager's dashboard, and the sweep that runs
    // when a membership is deactivated.
    index('idx_plants_manager').on(t.managerMembershipId),
  ],
);

/**
 * warehouses — one row per building or stores area that holds material. A plant has many
 * (receiving, raw material, WIP, finished goods, scrap), and each one is a FLAT child of its
 * plant.
 *
 * Deliberately flat for now. Nesting a store inside another store (a main store holding a
 * raw-material store holding a bonded cage) is designed in docs/32 §3.5 but NOT settled, and
 * a self-referencing column is not a cheap thing to carry speculatively: it hands the service
 * a cycle walk, a same-plant rule and a depth ceiling to enforce on every move, and every
 * subtree read pays for a depth nobody has agreed on. So the column lands with the rules,
 * not before them.
 *
 * `plant_id` is nullable because a 3PL, bonded or rented offsite warehouse belongs to no
 * plant of ours and stands on its own. That nullability is also what makes the composite FK
 * below safe: Postgres foreign keys default to MATCH SIMPLE, so a constraint is simply not
 * checked when one of its columns is NULL — the (plant_id, org_id) pair is enforced for every
 * plant-owned warehouse and skipped for a plantless one.
 */
export const warehouses = pgTable(
  'warehouses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Denormalized so every tenant-scoped read stays single-table; the composite FKs below
    // are what keep the copy honest rather than merely conventional.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The site this building stands in; NULL = no plant of ours (3PL, offsite, bonded).
    plantId: uuid('plant_id'),

    // Generated from the org's `warehouse` counter in the inserting transaction, like the
    // plant code. Unique per ORG, not per plant: a code that only holds within a plant is
    // ambiguous the moment it is scanned on its own.
    warehouseCode: text('warehouse_code').notNull(),
    warehouseCodeKey: text('warehouse_code_key').notNull(),
    name: text('name').notNull(),

    // Its own address only when the building is not at its plant's gate; NULL inherits the
    // plant's. A plantless warehouse is exactly the case that must set it — it has nothing to
    // inherit from.
    addressId: uuid('address_id').references(() => addresses.id, {
      onDelete: 'set null',
    }),
    // The stores in-charge. Same rule and same caveat as the plant manager: tenancy of this
    // membership is a SERVICE check, not something the FK can prove.
    managerMembershipId: uuid('manager_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),

    // The same free text for a building — "cold store, 8-18 °C", "3PL: quote their ref on every
    // GRN". Same reasoning and same non-searchability as `plants.note` above.
    note: text('note'),

    status: warehouseStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Matching (plant_id, org_id) against the plant's unique (id, org_id) is what makes the
    // denormalized org_id unfalsifiable — a warehouse cannot be attached to another tenant's
    // plant.
    //
    // NO ACTION rather than RESTRICT, deliberately: both refuse to orphan a warehouse, but
    // RESTRICT is checked immediately, so it would fire midway through the cascade that
    // deleting an ORGANIZATION starts (plants and warehouses are both cascade children, and
    // the order is not ours to choose). NO ACTION defers to the end of the statement, by which
    // point the referencing rows are gone too.
    foreignKey({
      columns: [t.plantId, t.orgId],
      foreignColumns: [plants.id, plants.orgId],
      name: 'warehouses_plant_fk',
    }),
    unique('uq_warehouses_org_code').on(t.orgId, t.warehouseCodeKey),
    // The composite-FK target for the storage tree beneath this table.
    unique('uq_warehouses_id_org').on(t.id, t.orgId),
    index('idx_warehouses_org_status').on(t.orgId, t.status),
    // "What is inside this plant" — the tree view, and the check before retiring a plant.
    index('idx_warehouses_plant').on(t.plantId),
    index('idx_warehouses_manager').on(t.managerMembershipId),
  ],
);

export type PlantRow = typeof plants.$inferSelect;
export type WarehouseRow = typeof warehouses.$inferSelect;
