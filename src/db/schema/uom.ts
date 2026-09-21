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
  UOM_CODE_PREFIX,
  UOM_CODE_SLUG_MAX_LENGTH,
  UOM_NAME_MAX_LENGTH,
  UOM_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { uomCategory, uomStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * uoms — the master list of units an org may count, weigh, measure or bill anything in. One row
 * per unit per org; nothing outside this table may invent one.
 *
 * ORG-scoped, not portal-scoped, like `inventory_items` and `plants`: a unit is a unit whether the
 * org is buying or selling that day, so one table serves both faces and nothing here reads
 * `portal_type`. Every read below is scoped by `org_id`, and an org's own units are the only ones
 * its lines may name — which is what makes "we sell in reels" a decision each company takes for
 * itself rather than one the platform takes for everybody.
 *
 * It supersedes the `unit_of_measure` pgEnum (`pcs`, `panel`) and the loose `text` that
 * `order_items.unit` and `invoice_items.unit` carry. Those columns are NOT repointed here yet:
 * switching them is a data migration that has to seed each org's master from every distinct unit
 * already stored against it, or existing rows become invalid the moment anything validates against
 * the master. Until that change lands this table is the catalogue and those columns are still their
 * old selves.
 *
 * Nothing is ever deleted. The unit printed on last March's invoice has to keep resolving, so
 * retirement is `status = 'disabled'`, which stops NEW references only.
 */
export const uoms = pgTable(
  'uoms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * DERIVED from the name rather than typed: 'Nos' becomes `uom-nos` (see `uomCodeOf`). It is the
     * value a line stores and a human reads in a CSV or a log, which is why it is a slug and not a
     * uuid — but it is unique per ORG, so two companies may each hold their own `uom-nos`.
     *
     * Frozen at creation, and this is the part worth knowing: a rename does NOT regenerate it,
     * because rows elsewhere point at this unit and a code that followed an edit would move under
     * them. So `uom-nos` can legitimately end up named 'Numbers' — the code is a snapshot of the
     * name the unit was created with, not a live rendering of it.
     */
    code: text('code').notNull(),

    // What a human picks it by in a dropdown ('Nos', 'Reel').
    name: text('name').notNull(),
    /**
     * What is printed next to a quantity ('nos', 'rl', 'kg'). Stored exactly as typed and compared
     * exactly as typed, because unit symbols ARE case-sensitive — `m` is a metre where `M` is the
     * mega prefix — so the case-folding used for names below would here merge two units that are
     * not the same thing.
     */
    symbol: text('symbol').notNull(),

    category: uomCategory('category').notNull(),

    // The picker's help line — "how this UOM is used". Null when nobody wrote one.
    description: text('description'),

    status: uomStatus('status').notNull().default('active'),

    // Who added it. `set null`, since losing the person cannot lose the unit. The FK proves the row
    // exists but NOT that it belongs to this org — the service enforces that, as it does for a
    // facility's manager.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * One code names exactly one unit within an org. No separate normalized key column, unlike
     * `plants.plant_code_key`: this code is generated already lower-case and slugged, and the CHECK
     * below is what keeps it that way, so the raw column IS the canonical form.
     */
    unique('uq_uoms_org_code').on(t.orgId, t.code),
    /**
     * Redundant as a key — `id` is unique on its own — and that is the point: a line that stores a
     * unit keeps its own `org_id` and points a COMPOSITE FK at this pair, so a row cannot name
     * another tenant's unit. Same trick as `uq_plants_id_org`.
     */
    unique('uq_uoms_id_org').on(t.id, t.orgId),
    /**
     * One display name per org, case-insensitively. A second 'Reel' under a different code is not a
     * new unit, it is the first one entered twice, and a picker offering both makes the choice a
     * coin toss for whoever is filling in the line.
     */
    uniqueIndex('uq_uoms_org_name_lower').on(t.orgId, sql`lower(${t.name})`),
    /**
     * And one symbol per org. This is the constraint that keeps a printed line readable: two units
     * both showing `rl` make "120 rl" ambiguous, and no care at the boundary undoes that once both
     * rows exist. Exact text, for the case-sensitivity reason above.
     */
    unique('uq_uoms_org_symbol').on(t.orgId, t.symbol),
    /**
     * The generated code's shape, enforced in the database because it is the value other rows will
     * store: the `uom-` prefix, then lower-case alphanumeric words separated by single hyphens — a
     * character set that survives a URL, a CSV and a printed label. `uomCodeOf` produces exactly
     * this; the constraint is the backstop for every other writer, a seed script included.
     */
    check(
      'uoms_code_chk',
      sql`${t.code} ~ '^uom-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(${t.code}) <= ${sql.raw(String(UOM_CODE_PREFIX.length + UOM_CODE_SLUG_MAX_LENGTH))}`,
    ),
    // Bounded and non-blank: a name is a dropdown entry, not a paragraph. The lengths are the
    // shared constants the request schemas validate against, so the two cannot drift into a
    // database rejecting what the boundary accepted.
    check(
      'uoms_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(UOM_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'uoms_symbol_chk',
      sql`char_length(${t.symbol}) BETWEEN 1 AND ${sql.raw(String(UOM_SYMBOL_MAX_LENGTH))} AND ${t.symbol} = btrim(${t.symbol})`,
    ),
    // The picker: this org's live units, grouped by what they measure.
    index('idx_uoms_org_status').on(t.orgId, t.status, t.category),
  ],
);

export type UomRow = typeof uoms.$inferSelect;
