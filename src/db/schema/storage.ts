import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { binPurpose, storageLocationStatus } from './enums.js';
import { warehouses } from './facilities.js';
import { memberships, organizations } from './identity.js';

/**
 * The storage grid inside a warehouse: zone → aisle → rack → shelf → bin. Five tables, one
 * per level, and that is the central decision of this file (docs/32 §4).
 *
 * ONE table with a `level` column was the alternative, and it is what Odoo does. It was
 * rejected because these levels are not the same kind of thing wearing different labels: a
 * zone has an ESD classification and a temperature band, a rack has a load rating, a shelf
 * has a height off the floor, a bin has internal dimensions and a mixed-parts policy. In a
 * single table each of those is a nullable column that means something for a fifth of the
 * rows — or an unvalidated jsonb blob — and "a bin cannot contain a bin" becomes a service
 * rule nobody can enforce retroactively. Split, every legal parentage is a real foreign key.
 *
 * LEVELS ARE SKIPPABLE, which is the reason for the shape below. Real sites do not have all
 * five: a floor-stacked bulk area is warehouse → zone → bin, a small stockroom is
 * warehouse → bin, and demanding the full chain makes people invent dummy "Aisle 0" rows
 * that then have to be maintained forever. So each table carries:
 *
 *   - `warehouse_id` NOT NULL — the building is the one ancestor that always exists, which
 *     keeps "everything in this warehouse" a single indexed read per level rather than a
 *     recursive walk.
 *   - one nullable FK per LEGAL ANCESTOR (a rack may hang off an aisle or straight off a
 *     zone), with a check that AT MOST ONE is set. Null across all of them means the row
 *     hangs directly off its warehouse.
 *
 * The at-most-one rule is what stops a row claiming two different places in the tree; the
 * composite FKs are what stop it claiming a place in another TENANT's tree. Every FK pairs
 * the parent's id with this row's `org_id` against the parent's `unique (id, org_id)`, so the
 * denormalized `org_id` cannot be falsified. All of them are NO ACTION rather than RESTRICT
 * for the reason spelled out in facilities.ts: RESTRICT fires midway through the cascade that
 * deleting an organization starts, NO ACTION defers to the end of the statement.
 *
 * Every level's code is GENERATED from its own per-org counter in `org_code_sequences`
 * (ZN-001, AI-004, BIN-000412) inside the transaction that inserts the row, so a label says
 * what kind of thing it names and no two levels share a series. Each raw code has a
 * normalized `*_code_key` companion that carries the uniqueness, exactly as plants do.
 *
 * Nothing here is ever deleted: stock history, GRNs and printed labels name a location
 * forever, so `status` is the only retirement mechanism.
 */

/**
 * zones — a functional area of a warehouse: receiving, raw store, WIP, quarantine, finished
 * goods, scrap. The widest level, and the one that carries the ENVIRONMENT, because that is
 * how an electronics store is actually partitioned: an ESD-protected area, a dry room, a
 * temperature-controlled cabinet bay.
 *
 * Hangs straight off its warehouse — there is no level above it inside a building — so it has
 * no nullable ancestor columns and needs no at-most-one-parent check.
 */
export const zones = pgTable(
  'zones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull(),

    zoneCode: text('zone_code').notNull(),
    zoneCodeKey: text('zone_code_key').notNull(),
    name: text('name').notNull(),

    // The EPA flag. Not cosmetic and not derivable: a moisture- or static-sensitive part put
    // away outside an ESD-protected area is a quality event, so put-away has to be able to
    // ask the question of the location it is about to write to.
    isEsdProtected: boolean('is_esd_protected').notNull().default(false),
    // The band the area is held to, °C, NULL where it is simply ambient. Both ends stored
    // rather than one "controlled" flag, because the number is what an audit asks for and
    // what an excursion is judged against.
    minTemperatureC: numeric('min_temperature_c', { precision: 5, scale: 2 }),
    maxTemperatureC: numeric('max_temperature_c', { precision: 5, scale: 2 }),
    // The ceiling for a dry area, %RH. Moisture-sensitive devices have a floor life that only
    // pauses below a stated humidity, which is why this belongs to the LOCATION and not to
    // the part.
    maxRelativeHumidityPercent: numeric('max_relative_humidity_percent', {
      precision: 5,
      scale: 2,
    }),

    status: storageLocationStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'zones_warehouse_fk',
    }),
    // A band that reads backwards is a data-entry slip the database can catch. Lenient about
    // nulls on purpose: an open-ended band — a minimum with no maximum, "keep above 15°C" — is
    // a legitimate instruction, so only a pair that is BOTH present is compared.
    check(
      'zones_temperature_band_chk',
      sql`${t.minTemperatureC} is null or ${t.maxTemperatureC} is null or ${t.minTemperatureC} <= ${t.maxTemperatureC}`,
    ),
    unique('uq_zones_org_code').on(t.orgId, t.zoneCodeKey),
    // The composite-FK target for every level that may hang off a zone.
    unique('uq_zones_id_org').on(t.id, t.orgId),
    // "What is in this building, live" — the tree view and the put-away picker.
    index('idx_zones_warehouse_status').on(t.warehouseId, t.status),
  ],
);

/**
 * aisles — a walkway between runs of racking, and the level that exists for NAVIGATION rather
 * than for storage: nothing is booked to an aisle, but the order a picker walks them decides
 * how long a pick list takes. Deliberately thin for that reason; a field that describes what
 * is stored belongs to the rack or bin below it.
 */
export const aisles = pgTable(
  'aisles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull(),
    // The zone this aisle runs through; NULL = the warehouse is not divided into zones.
    zoneId: uuid('zone_id'),

    aisleCode: text('aisle_code').notNull(),
    aisleCodeKey: text('aisle_code_key').notNull(),
    name: text('name').notNull(),

    // Walk order, low first. The only thing that makes a pick list a route instead of a list:
    // sorting by code gives alphabetical order, which is not the order the aisles physically
    // run. Sparse on purpose (10, 20, 30…) so an aisle can be inserted between two others.
    traversalSequence: integer('traversal_sequence'),

    status: storageLocationStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'aisles_warehouse_fk',
    }),
    // Unchecked when zone_id is NULL (MATCH SIMPLE), which is exactly how a zoneless
    // warehouse is allowed to have aisles.
    foreignKey({
      columns: [t.zoneId, t.orgId],
      foreignColumns: [zones.id, zones.orgId],
      name: 'aisles_zone_fk',
    }),
    unique('uq_aisles_org_code').on(t.orgId, t.aisleCodeKey),
    unique('uq_aisles_id_org').on(t.id, t.orgId),
    index('idx_aisles_warehouse_status').on(t.warehouseId, t.status),
    // "What is in this zone", and the check before a zone is retired.
    index('idx_aisles_zone').on(t.zoneId),
  ],
);

/**
 * racks — a bay of racking, a cabinet, a cupboard: the structure that holds the shelves. The
 * level that carries the LOAD RATING, since that is a property of the steel and not of the
 * shelf plate or the bin sitting on it.
 *
 * May hang off an aisle, or straight off a zone (a lone cabinet in a quarantine area), or off
 * the warehouse itself.
 */
export const racks = pgTable(
  'racks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull(),
    aisleId: uuid('aisle_id'),
    zoneId: uuid('zone_id'),

    rackCode: text('rack_code').notNull(),
    rackCodeKey: text('rack_code_key').notNull(),
    name: text('name').notNull(),

    // What the bay may carry in total, kg. A safety limit rather than a description, which is
    // why it lives here and not in a notes field: it is the number a put-away can refuse
    // against once weights are tracked.
    maxLoadKg: numeric('max_load_kg', { precision: 10, scale: 2 }),

    status: storageLocationStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'racks_warehouse_fk',
    }),
    foreignKey({
      columns: [t.aisleId, t.orgId],
      foreignColumns: [aisles.id, aisles.orgId],
      name: 'racks_aisle_fk',
    }),
    foreignKey({
      columns: [t.zoneId, t.orgId],
      foreignColumns: [zones.id, zones.orgId],
      name: 'racks_zone_fk',
    }),
    // One place in the tree, or none. Without this a rack could name both an aisle and a zone
    // the aisle does not belong to, and the two answers to "where is this rack" would
    // disagree — the kind of split that only shows up when someone counts stock.
    check('racks_one_parent_chk', sql`num_nonnulls(${t.aisleId}, ${t.zoneId}) <= 1`),
    unique('uq_racks_org_code').on(t.orgId, t.rackCodeKey),
    unique('uq_racks_id_org').on(t.id, t.orgId),
    index('idx_racks_warehouse_status').on(t.warehouseId, t.status),
    index('idx_racks_aisle').on(t.aisleId),
    index('idx_racks_zone').on(t.zoneId),
  ],
);

/**
 * shelves — one level of a rack. Worth its own row because a picker is told a level, a label
 * is printed per level, and the two things that vary between them — how high off the floor
 * the level is and what that plate will take — are what decide whether a heavy reel may go
 * there.
 */
export const shelves = pgTable(
  'shelves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull(),
    rackId: uuid('rack_id'),
    aisleId: uuid('aisle_id'),
    zoneId: uuid('zone_id'),

    shelfCode: text('shelf_code').notNull(),
    shelfCodeKey: text('shelf_code_key').notNull(),
    name: text('name').notNull(),

    // Which level of the rack, counting up from 1 at the bottom. Separate from the code
    // because the code is a label in a per-org series and this is a position: "the third
    // level" has to be answerable without parsing text.
    levelNumber: integer('level_number'),
    // Height of the plate off the floor, mm. Integer millimetres, not a decimal: the grid is
    // measured with a tape, and integers keep sorting and arithmetic exact.
    heightFromFloorMm: integer('height_from_floor_mm'),
    maxLoadKg: numeric('max_load_kg', { precision: 10, scale: 2 }),

    status: storageLocationStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'shelves_warehouse_fk',
    }),
    foreignKey({
      columns: [t.rackId, t.orgId],
      foreignColumns: [racks.id, racks.orgId],
      name: 'shelves_rack_fk',
    }),
    foreignKey({
      columns: [t.aisleId, t.orgId],
      foreignColumns: [aisles.id, aisles.orgId],
      name: 'shelves_aisle_fk',
    }),
    foreignKey({
      columns: [t.zoneId, t.orgId],
      foreignColumns: [zones.id, zones.orgId],
      name: 'shelves_zone_fk',
    }),
    check(
      'shelves_one_parent_chk',
      sql`num_nonnulls(${t.rackId}, ${t.aisleId}, ${t.zoneId}) <= 1`,
    ),
    unique('uq_shelves_org_code').on(t.orgId, t.shelfCodeKey),
    unique('uq_shelves_id_org').on(t.id, t.orgId),
    index('idx_shelves_warehouse_status').on(t.warehouseId, t.status),
    index('idx_shelves_rack').on(t.rackId),
    index('idx_shelves_aisle').on(t.aisleId),
    index('idx_shelves_zone').on(t.zoneId),
  ],
);

/**
 * bins — the ATOMIC storage location: the narrowest thing a quantity can be booked to, and
 * the one level in this file that stock will point at. Everything above it is structure; this
 * is where material physically is.
 *
 * That makes it the level a label is scanned from, so its code is the longest series
 * (BIN-000412) and its `unique (id, org_id)` is what stock rows will reference to prove they
 * have not been booked into another tenant's bin.
 */
export const bins = pgTable(
  'bins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull(),
    shelfId: uuid('shelf_id'),
    rackId: uuid('rack_id'),
    aisleId: uuid('aisle_id'),
    zoneId: uuid('zone_id'),

    binCode: text('bin_code').notNull(),
    binCodeKey: text('bin_code_key').notNull(),
    name: text('name').notNull(),

    // Internal clear dimensions, mm. Nullable because a "bin" is often a marked floor square
    // or a drawer slot nobody has measured; where they are known they are what answers
    // "will this reel fit" before a picker walks there.
    lengthMm: integer('length_mm'),
    widthMm: integer('width_mm'),
    heightMm: integer('height_mm'),

    // Whether more than one part number may share the bin. Defaults to FALSE because a
    // single-part bin is what makes a blind cycle count meaningful and a mispick unlikely;
    // mixing is a decision someone takes for bulk consumables, not the norm the system
    // assumes. The rule itself is enforced on put-away — the database cannot see what is
    // already in the bin from here.
    allowsMixedItems: boolean('allows_mixed_items').notNull().default(false),

    /**
     * The bin a warehouse can receive into before anyone has built shelving.
     *
     * A stock quantity names a bin and `stock_positions.bin_id` is NOT NULL, so booking to
     * "somewhere in the building" is not expressible — which would make a brand-new warehouse
     * unable to accept a delivery at all. Creating a warehouse therefore creates its system
     * bins in the same transaction, and this flags them so they are not mistaken for shelving
     * somebody laid out.
     */
    isSystemDefault: boolean('is_system_default').notNull().default(false),

    /**
     * What this bin is FOR — a PUT-AWAY ROUTING HINT, and never an eligibility input.
     *
     * A bin with `purpose = 'quality_hold'` does not make its contents ineligible:
     * `stock_positions.quality_state` decides that alone, and the two must never be inferred
     * from one another. Otherwise moving a carton onto the accepted rack becomes a quality
     * decision that no inspector made, and a rejection can be laundered by a forklift.
     *
     * Nullable, because a bin somebody laid out on a shelf is just storage and does not need a
     * declared purpose.
     */
    purpose: binPurpose('purpose'),

    status: storageLocationStatus('status').notNull().default('active'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.warehouseId, t.orgId],
      foreignColumns: [warehouses.id, warehouses.orgId],
      name: 'bins_warehouse_fk',
    }),
    foreignKey({
      columns: [t.shelfId, t.orgId],
      foreignColumns: [shelves.id, shelves.orgId],
      name: 'bins_shelf_fk',
    }),
    foreignKey({
      columns: [t.rackId, t.orgId],
      foreignColumns: [racks.id, racks.orgId],
      name: 'bins_rack_fk',
    }),
    foreignKey({
      columns: [t.aisleId, t.orgId],
      foreignColumns: [aisles.id, aisles.orgId],
      name: 'bins_aisle_fk',
    }),
    foreignKey({
      columns: [t.zoneId, t.orgId],
      foreignColumns: [zones.id, zones.orgId],
      name: 'bins_zone_fk',
    }),
    check(
      'bins_one_parent_chk',
      sql`num_nonnulls(${t.shelfId}, ${t.rackId}, ${t.aisleId}, ${t.zoneId}) <= 1`,
    ),
    unique('uq_bins_org_code').on(t.orgId, t.binCodeKey),
    // The composite-FK target for stock: a quantity names (bin_id, org_id), so it cannot be
    // booked into a bin belonging to anyone else.
    unique('uq_bins_id_org').on(t.id, t.orgId),
    index('idx_bins_warehouse_status').on(t.warehouseId, t.status),
    index('idx_bins_shelf').on(t.shelfId),
    index('idx_bins_rack').on(t.rackId),
    index('idx_bins_aisle').on(t.aisleId),
    index('idx_bins_zone').on(t.zoneId),
    /**
     * ONE system bin per purpose per warehouse. Partial, so the constraint applies only to the
     * generated ones and leaves hand-laid bins alone — and unique, so the receipt path can
     * resolve "the receiving bin for this warehouse" to exactly one row rather than picking
     * arbitrarily from several.
     */
    uniqueIndex('uq_bins_warehouse_system_purpose')
      .on(t.warehouseId, t.purpose)
      .where(sql`${t.isSystemDefault} = true`),
  ],
);

export type ZoneRow = typeof zones.$inferSelect;
export type AisleRow = typeof aisles.$inferSelect;
export type RackRow = typeof racks.$inferSelect;
export type ShelfRow = typeof shelves.$inferSelect;
export type BinRow = typeof bins.$inferSelect;
