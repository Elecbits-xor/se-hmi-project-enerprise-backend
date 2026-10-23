import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { distributorCategorySource } from './enums.js';
import { materialCategories } from './material-categories.js';

/**
 * distributor_categories — what DigiKey and Mouser call a kind of part ("Zener Diodes"), as ONE
 * tree, and the bridge from those names to our own material categories.
 *
 * Platform-wide: there is no `org_id`. These are the distributors' names, the same for every org.
 *
 * THE TREE. DigiKey publishes its whole tree with ids, so its rows carry `external_id` and their
 * real parents. Mouser has no ids and reports only a leaf name per part, so a Mouser row hangs under
 * the DigiKey category it matches. Both distributors therefore share DigiKey's 50 top-level
 * parents, and one mapping covers both.
 *
 * THE MAPPING. `material_category_id` is set on a few rows only — the 50 parents and the overrides
 * (Discrete › Diodes → Dio). A part's category is found by walking up from its own row to the first
 * mapped one, so every subcategory inherits its parent's mapping. It points at SHARED material
 * categories only, which is why it can live here rather than per org.
 *
 * Seeded from `features/material-categories/seed/distributor-categories.json` and
 * `category-mapping.json`; extended at MPN lookup when a distributor reports a category not yet
 * here.
 */
export const distributorCategories = pgTable(
  'distributor_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: distributorCategorySource('source').notNull(),
    // DigiKey's CategoryId. Null for Mouser, which has none.
    externalId: text('external_id'),
    // As the distributor spells it.
    name: text('name').notNull(),
    // Null for a top-level parent. Set null if a parent is ever removed, so the child resolves to
    // the fallback rather than disappearing.
    parentId: uuid('parent_id').references((): AnyPgColumn => distributorCategories.id, {
      onDelete: 'set null',
    }),
    // The shared material category this row and everything below it files under.
    materialCategoryId: uuid('material_category_id').references(
      () => materialCategories.id,
      {
        onDelete: 'set null',
      },
    ),
    // A Mouser category met during a lookup and placed automatically: shown on the review list
    // until someone confirms where it belongs.
    needsReview: boolean('needs_review').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One row per DigiKey category: the sync matches by id, because names get renamed.
    uniqueIndex('uq_distributor_categories_external')
      .on(t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    /*
     * One row per Mouser name. Not for DigiKey: its names repeat across branches ("Accessories"
     * sits under a dozen parents), so only its id identifies a row.
     */
    uniqueIndex('uq_distributor_categories_mouser_name')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.source} = 'mouser'`),
    // The walk up the tree, one parent at a time.
    index('idx_distributor_categories_parent').on(t.parentId),
  ],
);

export type DistributorCategoryRow = typeof distributorCategories.$inferSelect;
export type NewDistributorCategoryRow = typeof distributorCategories.$inferInsert;
