import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  MATERIAL_CATEGORY_CODE_PATTERN,
  MATERIAL_CATEGORY_NAME_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { materialCategoryStatus, materialItemType } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * material_categories — what materials ARE (Resistor, Capacitor, PCB…), and the thing distributor
 * categories and storage rules map to.
 *
 * TWO KINDS OF ROW in one table:
 *   - SHARED defaults (`org_id` null): the one list every org sees, managed by the platform team
 *     and loaded from `features/material-categories/seed/category-mapping.json`. Distributor
 *     categories map only to these, which is why that mapping can be shared too.
 *   - An org's OWN categories (`org_id` set): extra groups an org adds for things it makes itself
 *     (a "Soundbox" assembly). Visible to that org only, and never a target of auto-filing.
 * A shared row is stored once, never copied per org.
 *
 * `materials.specs.category` keeps holding the CODE, not this row's id: it is a value inside JSON,
 * which a foreign key cannot reach, and the code is what the IPN prints. The service validates it
 * against this table instead.
 *
 * Nothing is ever deleted. A category is printed in IPNs and named by stored materials, so
 * retirement is `status = 'disabled'`, which stops NEW references only.
 */
export const materialCategories = pgTable(
  'material_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Null for a shared default; set for a category one org added for itself.
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * The segment an IPN prints: `Res` in `EL-Res-0000001`. Frozen at creation: renaming a
     * category must not change the meaning of every IPN already printed with its code, so edits
     * touch the name and never this.
     */
    code: text('code').notNull(),
    // What a person picks it by ('Capacitor').
    name: text('name').notNull(),
    // The one kind of material that may use it: a Resistor is a component, PCB is a board.
    itemType: materialItemType('item_type').notNull(),
    // The picker's help line. Null when nobody wrote one.
    description: text('description'),
    status: materialCategoryStatus('status').notNull().default('active'),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * Case-folded, so `Res` and `RES` cannot both exist: an IPN read aloud or typed back must name
     * one category. Split by kind of row, because NULLs are distinct in a plain unique index and
     * two shared rows with the same code would otherwise both insert. An org code that repeats a
     * SHARED code is refused by the service, which is the only place that sees both rows.
     */
    uniqueIndex('uq_material_categories_shared_code_lower')
      .on(sql`lower(${t.code})`)
      .where(sql`${t.orgId} IS NULL`),
    uniqueIndex('uq_material_categories_shared_name_lower')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.orgId} IS NULL`),
    uniqueIndex('uq_material_categories_org_code_lower')
      .on(t.orgId, sql`lower(${t.code})`)
      .where(sql`${t.orgId} IS NOT NULL`),
    uniqueIndex('uq_material_categories_org_name_lower')
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.orgId} IS NOT NULL`),
    check(
      'material_categories_code_chk',
      sql`${t.code} ~ ${sql.raw(`'${MATERIAL_CATEGORY_CODE_PATTERN}'`)}`,
    ),
    check(
      'material_categories_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(MATERIAL_CATEGORY_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    // The picker's read: an org's active categories for one kind of material.
    index('idx_material_categories_org_status_type').on(t.orgId, t.status, t.itemType),
  ],
);

export type MaterialCategoryRow = typeof materialCategories.$inferSelect;
export type NewMaterialCategoryRow = typeof materialCategories.$inferInsert;
