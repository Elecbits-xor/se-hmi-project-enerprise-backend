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
  UOM_REQUEST_REASON_MAX_LENGTH,
  UOM_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { uomCategory, uomRequestStatus, uomStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * uoms — the ONE list of units anything on the platform may be counted, weighed, measured or
 * billed in. Platform-wide: there is no `org_id`, and every organization reads the same rows.
 *
 * Platform-wide because units cross organizations. A vendor quotes, the customer orders, the
 * vendor ships and the customer receives — four documents, two companies, one quantity. With a
 * master per org, "10 reels" on the vendor's quote named a row the customer's org might not have,
 * and every shared document would have needed a snapshot of the unit or a mapping between the two
 * lists. One list removes the question: both sides point at the same row.
 *
 * So only the platform creates, edits and retires a unit. An organization that needs one it does
 * not see asks for it (`uom_requests` below), and staff decide.
 *
 * It supersedes the `unit_of_measure` pgEnum (`pcs`, `panel`) and the loose `text` that
 * `order_items.unit` and `invoice_items.unit` carry. Those columns are NOT repointed here yet —
 * that is a data migration per table, planned in steps (quotes, then checkout, then receiving).
 *
 * Nothing is ever deleted. The unit printed on last March's invoice has to keep resolving, so
 * retirement is `status = 'disabled'`, which stops NEW references only.
 */
export const uoms = pgTable(
  'uoms',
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
    unique('uq_uoms_code').on(t.code),
    /**
     * One display name, case-insensitively. A second 'Reel' under a different code is not a new
     * unit, it is the first one entered twice, and a picker offering both makes the choice a coin
     * toss for whoever is filling in the line.
     */
    uniqueIndex('uq_uoms_name_lower').on(sql`lower(${t.name})`),
    /**
     * And one symbol. This is the constraint that keeps a printed line readable: two units both
     * showing `rl` make "120 rl" ambiguous. Exact text, for the case-sensitivity reason above.
     */
    unique('uq_uoms_symbol').on(t.symbol),
    /**
     * The generated code's shape, enforced in the database because it is the value other rows will
     * name: the `uom-` prefix, then lower-case alphanumeric words separated by single hyphens — a
     * character set that survives a URL, a CSV and a printed label. `uomCodeOf` produces exactly
     * this; the constraint is the backstop for every other writer, the seed migration included.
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
    // The picker: live units, grouped by what they measure.
    index('idx_uoms_status_category').on(t.status, t.category),
  ],
);

export type UomRow = typeof uoms.$inferSelect;

/**
 * uom_requests — an organization asking the platform for a unit the list does not have.
 *
 * The org's side of a platform-owned list: any member may ask, from either face, and staff approve
 * (which creates the unit and links it here) or reject (with a reason the org is shown). A request
 * never edits the list itself; approval is the only road from here to `uoms`.
 *
 * `name`, `symbol` and `category` are what the org ASKED for, kept as asked. Staff may approve with
 * adjustments — a spelling fix, a symbol already taken — so the unit created can differ, and
 * `uom_id` is what says which unit the request became.
 */
export const uomRequests = pgTable(
  'uom_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The asking org. Cascade: a request is that org's correspondence and means nothing without it.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Who asked — their membership in that org, whichever face they asked from.
    requestedByMembershipId: uuid('requested_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    name: text('name').notNull(),
    symbol: text('symbol').notNull(),
    category: uomCategory('category').notNull(),
    // Why the org needs it — what staff read to decide. Optional: "Sq. Dm" often explains itself.
    reason: text('reason'),

    status: uomRequestStatus('status').notNull().default('pending'),

    // The platform side of the decision. All null while pending — see the CHECKs.
    reviewedByMembershipId: uuid('reviewed_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),
    // The unit an approval created. `restrict`: units are never deleted, and this must not be the
    // exception that quietly erases the record of what a request became.
    uomId: uuid('uom_id').references(() => uoms.id, { onDelete: 'restrict' }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * One PENDING request per unit name across the platform. Staff decide a unit once, not once per
     * org that asked for it; a second org asking for 'Sq. Dm' while the first request waits is told
     * so rather than queuing a duplicate. Decided requests fall out of the index, so a rejected name
     * can be asked for again.
     */
    uniqueIndex('uq_uom_requests_pending_name')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.status} = 'pending'`),
    // The decision's fields travel with the status: pending has none, approved names its unit,
    // rejected says why. Enforced here so no writer can leave a request half-decided.
    check(
      'uom_requests_decision_chk',
      sql`(${t.status} = 'pending' AND ${t.reviewedAt} IS NULL AND ${t.uomId} IS NULL AND ${t.rejectReason} IS NULL)
        OR (${t.status} = 'approved' AND ${t.reviewedAt} IS NOT NULL AND ${t.uomId} IS NOT NULL AND ${t.rejectReason} IS NULL)
        OR (${t.status} = 'rejected' AND ${t.reviewedAt} IS NOT NULL AND ${t.uomId} IS NULL AND ${t.rejectReason} IS NOT NULL)`,
    ),
    check(
      'uom_requests_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(UOM_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'uom_requests_symbol_chk',
      sql`char_length(${t.symbol}) BETWEEN 1 AND ${sql.raw(String(UOM_SYMBOL_MAX_LENGTH))} AND ${t.symbol} = btrim(${t.symbol})`,
    ),
    check(
      'uom_requests_reason_chk',
      sql`char_length(${t.reason}) <= ${sql.raw(String(UOM_REQUEST_REASON_MAX_LENGTH))} AND char_length(${t.rejectReason}) <= ${sql.raw(String(UOM_REQUEST_REASON_MAX_LENGTH))}`,
    ),
    // The org's own list, newest first.
    index('idx_uom_requests_org_created').on(t.orgId, t.createdAt),
    // The staff queue: pending first, oldest first.
    index('idx_uom_requests_status_created').on(t.status, t.createdAt),
  ],
);

export type UomRequestRow = typeof uomRequests.$inferSelect;
