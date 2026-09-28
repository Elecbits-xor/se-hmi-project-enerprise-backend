import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  PACKAGING_CODE_PREFIX,
  PACKAGING_CODE_SLUG_MAX_LENGTH,
  PACKAGING_NAME_MAX_LENGTH,
  PACKAGING_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { packagingStatus } from './enums.js';
import { memberships } from './identity.js';

/**
 * global_packagings — the ONE list of physical forms material arrives in: reel, tray, tube, bag, box,
 * strip. Platform-wide, like `global_uoms`, and written only by the platform.
 *
 * **A packaging is not a unit, which is why this is a second table rather than a category inside
 * `global_uoms`.** A unit is a fixed amount — a kilogram is a kilogram wherever it is written — while a
 * box is a container whose contents vary: one holds 100 pieces, the next 50. A line that reads
 * "2 box" says nothing about how much arrived, so the quantity is counted in a UNIT and the
 * packaging travels beside it: `10000 pcs on 2 reels`, never `2 reel`.
 *
 * ONE flat list, deliberately: the same form sits on both sides of the business — a box supplies
 * parts and ships finished assemblies — so splitting the rows by which side they serve would force
 * either an arbitrary choice or two rows under invented names. What narrows a picker is the column
 * doing the asking, not a label here.
 *
 * It supersedes the `component_packaging` and `packaging_type` pg enums, and the free text in
 * `shipment_items.packaging`. Those are NOT repointed here: each is a data migration done when the
 * lines that name them move, and until then this table is the catalogue and they are still
 * themselves.
 *
 * Nothing is ever deleted. A receipt from last March names the form its goods arrived in, so
 * retirement is `status = 'disabled'`, which stops NEW references only.
 */
export const globalPackagings = pgTable(
  'global_packagings',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * DERIVED from the name rather than typed: 'Cut Tape' becomes `pkg-cut-tape`, exactly as a
     * unit's code is derived. Frozen at creation — a rename does not regenerate it, because rows
     * elsewhere will name this string.
     */
    code: text('code').notNull(),

    // What a human picks it by in a dropdown ('Reel', 'Anti-static Bag').
    name: text('name').notNull(),
    /**
     * What is printed where the form is named in running text — "10000 pcs on 2 reels". Derived as
     * the name lower-cased (`packagingSymbolOf`), which is why it is not the UOM's case-sensitive
     * abbreviation: there is no `kg`-versus-`KG` distinction to preserve in a word, and nothing
     * references this value, so the platform may correct it without moving anything.
     */
    symbol: text('symbol').notNull(),

    // The picker's help line — what this form actually is. Null when nobody wrote one.
    description: text('description'),

    status: packagingStatus('status').notNull().default('active'),

    // The platform staff member who added it. Null for the rows the seed script writes, and
    // `set null`, since losing the person cannot lose the packaging.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One code names exactly one packaging. Generated already lower-case and slugged, and the
    // CHECK below keeps it that way, so the raw column IS the canonical form.
    unique('uq_global_packagings_code').on(t.code),
    /**
     * One display name, case-insensitively. A second 'Box' is not a new form, it is the first one
     * entered twice, and a picker offering both makes the choice a coin toss for whoever is filling
     * in the line.
     */
    uniqueIndex('uq_global_packagings_name_lower').on(sql`lower(${t.name})`),
    // And one symbol, for the same reason: two rows both printing 'box' make "2 box" ambiguous.
    // Case-insensitive, unlike a UOM symbol — these are words, and 'Box' and 'box' are one word.
    uniqueIndex('uq_global_packagings_symbol_lower').on(sql`lower(${t.symbol})`),
    /**
     * The generated code's shape, enforced in the database because it is the value other rows will
     * name: the `pkg-` prefix, then lower-case alphanumeric words separated by single hyphens.
     */
    check(
      'global_packagings_code_chk',
      sql`${t.code} ~ '^pkg-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(${t.code}) <= ${sql.raw(String(PACKAGING_CODE_PREFIX.length + PACKAGING_CODE_SLUG_MAX_LENGTH))}`,
    ),
    // Bounded and non-blank: a name is a dropdown entry, not a paragraph. Same constants the
    // request schemas validate against, so the database cannot reject what the boundary accepted.
    check(
      'global_packagings_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(PACKAGING_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'global_packagings_symbol_chk',
      sql`char_length(${t.symbol}) BETWEEN 1 AND ${sql.raw(String(PACKAGING_SYMBOL_MAX_LENGTH))} AND ${t.symbol} = btrim(${t.symbol})`,
    ),
    // The picker: the live forms.
    index('idx_global_packagings_status').on(t.status),
  ],
);

export type PackagingRow = typeof globalPackagings.$inferSelect;

/** How the sub-line is supplied, frozen from `global_packagings`. Same reasoning as the UOM. */
export type QuotePackagingSnapshot = {
  id: string;
  code: string;
  name: string;
};
