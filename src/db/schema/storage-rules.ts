import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { storageRuleMode } from './enums.js';
import { warehouses } from './facilities.js';
import { memberships, organizations } from './identity.js';
import { materialCategories } from './material-categories.js';
import { aisles, bins, racks, shelves, zones } from './storage.js';

/**
 * storage_category_rules — what a storage location may hold: "row 02 of rack A takes resistors",
 * "this bin is overflow, anything goes".
 *
 * A rule sits on exactly ONE location, at any level from zone to bin, and a bin's rule is the one
 * NEAREST to it walking up the tree (bin, then its shelf, rack, aisle, zone). So a whole rack is
 * mapped with one row, and a single row or bin inside it overrides that with one more. A lower
 * rule REPLACES the one above it, it never adds to it. No rule anywhere up the chain means
 * anything may be stored, so an org that never sets a rule sees no change.
 *
 * One nullable FK per level, exactly one set, mirroring how the storage tree itself records a
 * parent (see storage.ts): every target is a real foreign key, and each FK pairs the location
 * with this row's `org_id`, so a rule cannot be written onto another tenant's rack.
 *
 * "Same as the level above" is not stored: it is the absence of a row. Setting a location back to
 * it deletes its rule.
 */
export const storageCategoryRules = pgTable(
  'storage_category_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The building the location is in. Denormalized like every storage level carries it, so
    // "every rule in this warehouse" is one indexed read rather than a join per level.
    warehouseId: uuid('warehouse_id').notNull(),

    zoneId: uuid('zone_id'),
    aisleId: uuid('aisle_id'),
    rackId: uuid('rack_id'),
    shelfId: uuid('shelf_id'),
    binId: uuid('bin_id'),

    mode: storageRuleMode('mode').notNull(),

    // Who last set it. There is no general audit log, so the rule carries its own answer to
    // "who decided this rack takes capacitors".
    updatedByMembershipId: uuid('updated_by_membership_id').references(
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
      name: 'storage_category_rules_warehouse_fk',
    }),
    foreignKey({
      columns: [t.zoneId, t.orgId],
      foreignColumns: [zones.id, zones.orgId],
      name: 'storage_category_rules_zone_fk',
    }),
    foreignKey({
      columns: [t.aisleId, t.orgId],
      foreignColumns: [aisles.id, aisles.orgId],
      name: 'storage_category_rules_aisle_fk',
    }),
    foreignKey({
      columns: [t.rackId, t.orgId],
      foreignColumns: [racks.id, racks.orgId],
      name: 'storage_category_rules_rack_fk',
    }),
    foreignKey({
      columns: [t.shelfId, t.orgId],
      foreignColumns: [shelves.id, shelves.orgId],
      name: 'storage_category_rules_shelf_fk',
    }),
    foreignKey({
      columns: [t.binId, t.orgId],
      foreignColumns: [bins.id, bins.orgId],
      name: 'storage_category_rules_bin_fk',
    }),
    check(
      'storage_category_rules_one_target_chk',
      sql`num_nonnulls(${t.zoneId}, ${t.aisleId}, ${t.rackId}, ${t.shelfId}, ${t.binId}) = 1`,
    ),
    // One rule per location. NULLs are distinct, so each column is unique on its own.
    unique('uq_storage_category_rules_zone').on(t.zoneId),
    unique('uq_storage_category_rules_aisle').on(t.aisleId),
    unique('uq_storage_category_rules_rack').on(t.rackId),
    unique('uq_storage_category_rules_shelf').on(t.shelfId),
    unique('uq_storage_category_rules_bin').on(t.binId),
    index('idx_storage_category_rules_org_warehouse').on(t.orgId, t.warehouseId),
  ],
);

/**
 * storage_category_rule_items — the categories an `only` rule lists. An `any` rule lists none.
 *
 * The category is a plain FK, not paired with the org: shared categories have no org. Which
 * categories an org may name (its own and the shared ones, active) is checked by the service.
 * NO ACTION, like the storage tree: a category is retired, never deleted.
 */
export const storageCategoryRuleItems = pgTable(
  'storage_category_rule_items',
  {
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => storageCategoryRules.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => materialCategories.id),
  },
  (t) => [
    primaryKey({ columns: [t.ruleId, t.categoryId] }),
    // "Where may resistors go": the reverse lookup the category side of the UI reads.
    index('idx_storage_category_rule_items_category').on(t.categoryId),
  ],
);

export type StorageCategoryRuleRow = typeof storageCategoryRules.$inferSelect;
export type NewStorageCategoryRuleRow = typeof storageCategoryRules.$inferInsert;
