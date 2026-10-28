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
import { memberships } from './identity.js';

/**
 * global_uoms — the ONE list of units anything on the platform may be counted, weighed, measured or
 * billed in. Platform-wide: there is no `org_id`, and every organization reads the same rows.
 *
 * Platform-wide because units cross organizations. A vendor quotes, the customer orders, the
 * vendor ships and the customer receives — four documents, two companies, one quantity. With a
 * master per org, "10 reels" on the vendor's quote named a row the customer's org might not have,
 * and every shared document would have needed a snapshot of the unit or a mapping between the two
 * lists. One list removes the question: both sides point at the same row.
 *
 * So only the platform creates, edits and retires a unit. An organization that needs one it does
 * not see asks for it — see `catalogue_requests`, which carries requests for a unit or a packaging
 * alike.
 *
 * It supersedes the `unit_of_measure` pgEnum (`pcs`, `panel`) and the loose `text` that the
 * billing tables carry. Repointing them is a data migration per table, planned in steps: quotes
 * and then checkout are done (`order_items.uom` is a snapshot of this catalogue), while
 * `invoice_items.unit` and the receiving enum are not.
 *
 * Nothing is ever deleted. The unit printed on last March's invoice has to keep resolving, so
 * retirement is `status = 'disabled'`, which stops NEW references only.
 */
export const globalUoms = pgTable(
  'global_uoms',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * DERIVED from the name rather than typed: 'Nos' becomes `uom-nos` (see `uomCodeOf`). It is the
     * value a person reads in a CSV, a log or a URL, which is why it is a slug and not a uuid.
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

    // Never changes once created: a quantity already recorded against this unit was a count, or a
    // weight, and re-filing the unit would silently re-file every one of them.
    category: uomCategory('category').notNull(),

    // The picker's help line — "how this UOM is used". Null when nobody wrote one.
    description: text('description'),

    status: uomStatus('status').notNull().default('active'),

    // The platform staff member who added it — their platform membership. Null for the units the
    // migration seeded, and `set null` since losing the person cannot lose the unit.
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * One code names exactly one unit on the platform. No separate normalized key column: the code
     * is generated already lower-case and slugged, and the CHECK below keeps it that way, so the
     * raw column IS the canonical form.
     */
    unique('uq_global_uoms_code').on(t.code),
    /**
     * One display name, case-insensitively. A second 'Reel' under a different code is not a new
     * unit, it is the first one entered twice, and a picker offering both makes the choice a coin
     * toss for whoever is filling in the line.
     */
    uniqueIndex('uq_global_uoms_name_lower').on(sql`lower(${t.name})`),
    /**
     * And one symbol. This is the constraint that keeps a printed line readable: two units both
     * showing `rl` make "120 rl" ambiguous. Exact text, for the case-sensitivity reason above.
     */
    unique('uq_global_uoms_symbol').on(t.symbol),
    /**
     * The generated code's shape, enforced in the database because it is the value other rows will
     * name: the `uom-` prefix, then lower-case alphanumeric words separated by single hyphens — a
     * character set that survives a URL, a CSV and a printed label. `uomCodeOf` produces exactly
     * this; the constraint is the backstop for every other writer, the seed migration included.
     */
    check(
      'global_uoms_code_chk',
      sql`${t.code} ~ '^uom-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(${t.code}) <= ${sql.raw(String(UOM_CODE_PREFIX.length + UOM_CODE_SLUG_MAX_LENGTH))}`,
    ),
    // Bounded and non-blank: a name is a dropdown entry, not a paragraph. The lengths are the
    // shared constants the request schemas validate against, so the two cannot drift into a
    // database rejecting what the boundary accepted.
    check(
      'global_uoms_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(UOM_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'global_uoms_symbol_chk',
      sql`char_length(${t.symbol}) BETWEEN 1 AND ${sql.raw(String(UOM_SYMBOL_MAX_LENGTH))} AND ${t.symbol} = btrim(${t.symbol})`,
    ),
    // The picker: live units, grouped by what they measure.
    index('idx_global_uoms_status_category').on(t.status, t.category),
  ],
);

export type UomRow = typeof globalUoms.$inferSelect;

/**
 * The unit a sub-line is priced in, FROZEN from `global_uoms` at save time.
 *
 * A snapshot, not a foreign key — which diverges from `containers` and `catalogue_requests`,
 * where a `uom_id` is stored and joined at read. Deliberate: a quote is a commercial document,
 * and this codebase already freezes the other things one is made of (`billingSnapshot`,
 * `shippingSnapshot`, the terms snapshots). If someone renames a UOM next year, a quote already
 * sent must still print what it printed. It also could not be a real FK here — it lives inside
 * `cost_breakdown` jsonb, where Postgres cannot enforce one.
 */
export type QuoteUomSnapshot = {
  id: string;
  code: string;
  name: string;
  symbol: string;
  category: string;
};
