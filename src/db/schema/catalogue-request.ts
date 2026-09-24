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
  CATALOGUE_REQUEST_REASON_MAX_LENGTH,
  PACKAGING_NAME_MAX_LENGTH,
  PACKAGING_SYMBOL_MAX_LENGTH,
} from '../../shared/constants/constants.js';
import { catalogueKind, catalogueRequestStatus, uomCategory } from './enums.js';
import { memberships, organizations } from './identity.js';
import { globalPackagings } from './packaging.js';
import { globalUoms } from './uom.js';

/**
 * catalogue_requests — an organization asking the platform for something the platform-owned lists
 * do not have: a unit of measure, or a packaging.
 *
 * ONE table for both, because the two asks are the same conversation — "we need X", answered by
 * staff with yes (the row is created) or no (with a reason) — and staff work one queue rather than
 * one per list. `kind` says which list the request is for, and decides which columns apply:
 *
 *   - `uom`       : `category` is required (what the unit measures) and `uom_id` names the result
 *   - `packaging` : `category` is meaningless and stays null; `packaging_id` names the result
 *
 * Both are enforced below rather than left to the service, because a half-answered request — one
 * marked approved that names nothing, or a unit request with no category — is a row no screen can
 * render and nothing can repair automatically.
 *
 * `name`, `symbol` and `category` are what the org ASKED for, kept as asked. Staff may approve with
 * adjustments — a spelling fix, a symbol already taken — so what was created can differ, and the
 * target id is what says what the request became.
 */
export const catalogueRequests = pgTable(
  'catalogue_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Which list is being asked about. Immutable: a request for a unit does not become a request
    // for a packaging — that is a different ask, and a new request.
    kind: catalogueKind('kind').notNull(),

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
    /**
     * What a requested UNIT measures. Null for a packaging, which measures nothing — that is the
     * whole reason packaging is a separate list, and the CHECK below keeps the null honest.
     */
    category: uomCategory('category'),
    // Why the org needs it — what staff read to decide. Optional: "Sq. Dm" often explains itself.
    reason: text('reason'),

    status: catalogueRequestStatus('status').notNull().default('pending'),

    // The platform side of the decision. All null while pending — see the CHECKs.
    reviewedByMembershipId: uuid('reviewed_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectReason: text('reject_reason'),

    /**
     * What an approval created — exactly one of these, matching `kind`. `restrict`: neither list
     * ever deletes a row, and this must not become the exception that quietly erases the record of
     * what a request became.
     */
    uomId: uuid('uom_id').references(() => globalUoms.id, { onDelete: 'restrict' }),
    packagingId: uuid('packaging_id').references(() => globalPackagings.id, {
      onDelete: 'restrict',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * One PENDING request per name PER KIND across the platform. Staff decide a name once, not once
     * per org that asked; a second org asking for 'Sq. Dm' while the first request waits is told so
     * rather than queuing a duplicate. Scoped by kind, since a unit and a packaging may legitimately
     * share a name ('Panel' counts boards; a panel could also be a form). Decided requests fall out
     * of the index, so a rejected name can be asked for again.
     */
    uniqueIndex('uq_catalogue_requests_pending_name')
      .on(t.kind, sql`lower(${t.name})`)
      .where(sql`${t.status} = 'pending'`),
    // A unit request says what it measures; a packaging request cannot.
    check(
      'catalogue_requests_category_chk',
      sql`(${t.kind} = 'uom' AND ${t.category} IS NOT NULL)
        OR (${t.kind} = 'packaging' AND ${t.category} IS NULL)`,
    ),
    /**
     * The decision's fields travel with the status: pending has none, approved names the row it
     * created IN THE MATCHING LIST, rejected says why. Enforced here so no writer can leave a
     * request half-decided, and so an approved unit request can never point at a packaging.
     */
    check(
      'catalogue_requests_decision_chk',
      sql`(${t.status} = 'pending' AND ${t.reviewedAt} IS NULL AND ${t.uomId} IS NULL AND ${t.packagingId} IS NULL AND ${t.rejectReason} IS NULL)
        OR (${t.status} = 'approved' AND ${t.reviewedAt} IS NOT NULL AND ${t.rejectReason} IS NULL
            AND ((${t.kind} = 'uom' AND ${t.uomId} IS NOT NULL AND ${t.packagingId} IS NULL)
              OR (${t.kind} = 'packaging' AND ${t.packagingId} IS NOT NULL AND ${t.uomId} IS NULL)))
        OR (${t.status} = 'rejected' AND ${t.reviewedAt} IS NOT NULL AND ${t.uomId} IS NULL AND ${t.packagingId} IS NULL AND ${t.rejectReason} IS NOT NULL)`,
    ),
    // Bounded like the lists themselves, so the database cannot reject what the boundary accepted.
    // The packaging bounds are the wider pair, and a unit request is checked down to its own limits
    // at the boundary.
    check(
      'catalogue_requests_name_chk',
      sql`char_length(${t.name}) BETWEEN 1 AND ${sql.raw(String(PACKAGING_NAME_MAX_LENGTH))} AND ${t.name} = btrim(${t.name})`,
    ),
    check(
      'catalogue_requests_symbol_chk',
      sql`char_length(${t.symbol}) BETWEEN 1 AND ${sql.raw(String(PACKAGING_SYMBOL_MAX_LENGTH))} AND ${t.symbol} = btrim(${t.symbol})`,
    ),
    check(
      'catalogue_requests_reason_chk',
      sql`char_length(${t.reason}) <= ${sql.raw(String(CATALOGUE_REQUEST_REASON_MAX_LENGTH))} AND char_length(${t.rejectReason}) <= ${sql.raw(String(CATALOGUE_REQUEST_REASON_MAX_LENGTH))}`,
    ),
    // The org's own list, newest first.
    index('idx_catalogue_requests_org_created').on(t.orgId, t.createdAt),
    // The staff queue: pending first, by kind.
    index('idx_catalogue_requests_status_kind').on(t.status, t.kind, t.createdAt),
  ],
);

export type CatalogueRequestRow = typeof catalogueRequests.$inferSelect;
