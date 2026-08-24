import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  char,
  foreignKey,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { fabProjects } from './projects.js';

/**
 * Fabrication quoting (mirrors the assembly quote tables exactly). The selling side (platform
 * staff, vendor orgs) quotes a customer's fabrication project; the chosen quote's amount is what
 * the fab checkout charges. Every "which one is chosen" is a single FK pointer, so exactly-one is
 * structural, not an `is_selected` flag to flip on two rows.
 *
 * The selection is THREE tiers:
 *   1. offer            — one priced quote by one person (a membership); many per project.
 *   2. org selection    — a quoting org's admin forwards ONE of its members' offers to client.
 *   3. client accept    — the customer accepts ONE forwarded submission (fab_quotes.
 *                         accepted_org_selection_id).
 *
 * Money is major units (rupees) as quoted; the fab checkout contributor converts to paise. Every
 * table denormalizes the CUSTOMER `org_id` and composite-FKs `(project_id, org_id)` to
 * fab_projects(id, org_id), so the tenant is unfalsifiable AND the quote can only attach to a
 * fab project.
 */

/**
 * fab_quotes — the parent quote sheet, one per fabrication project. Holds the client's final
 * accept (tier 3). `accepted_org_selection_id` points at an ORG SELECTION (a forwarded
 * submission), not a raw offer, so the client can only accept something an org forwarded.
 */
export const fabQuotes = pgTable(
  'fab_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (project owner), denormalized

    // Tier 3: the forwarded submission the client accepted. Circular FK -> the org-selection
    // table below; set null so removing a submission clears the accept rather than blocking it.
    acceptedOrgSelectionId: uuid('accepted_org_selection_id').references(
      (): AnyPgColumn => fabQuoteOrgSelections.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_quotes_project_fk',
    }).onDelete('cascade'),
    // One quote sheet per project — get-or-created on the first offer; also closes the
    // concurrent-create race.
    unique('uq_fab_quotes_project').on(t.projectId),
    index('idx_fab_quotes_org').on(t.orgId),
  ],
);

/**
 * fab_quote_offers — tier 1. One priced quote by one team member. `quoted_by_org_id` is the
 * VENDOR/PLATFORM org that authored it (durable, for grouping + the org-selection to reference);
 * `quoted_by_membership_id` is the person (set null on delete — a departed member's quote is
 * orphaned, not deleted). Uniqueness keys on the member: one quote per person, add-once then
 * modify.
 */
export const fabQuoteOffers = pgTable(
  'fab_quote_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fabQuoteId: uuid('fab_quote_id')
      .notNull()
      .references(() => fabQuotes.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(), // denormalized (customer project)
    orgId: uuid('org_id').notNull(), // the CUSTOMER org, denormalized

    // The selling-side org and person who authored this quote.
    quotedByOrgId: uuid('quoted_by_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    quotedByMembershipId: uuid('quoted_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    // Where the price came from: an API provider ('jlcpcb' | 'nextpcb' | 'pcbway' | …) whose
    // fetched price is attributed to the default vendor (elecbits), or 'vendor' for an org's own
    // submitted price. Text, not an enum, so a new provider is a data change. A 'vendor' row is
    // authored by a person (membership set); an API row is automated (membership null).
    source: text('source').notNull(), // jlcpcb, nextpcb, vendor
    // The API exchange, frozen for reproducibility/debugging — API-sourced rows only; NULL on a
    // 'vendor'-submitted price. `requestParams` is exactly what we sent; `response` is the
    // provider's raw payload as received.
    requestParams: jsonb('request_params'),
    response: jsonb('response'),

    currency: char('currency', { length: 3 }).notNull(),
    costBreakdown: jsonb('cost_breakdown').notNull(), // frozen line detail, Zod-validated
    // Major units (rupees) as the vendor quoted — Σ quantity × unitCost. The fab checkout
    // contributor converts to paise when it builds the order. numeric(14,2) keeps the paise.
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull(),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
    note: text('note'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_quote_offers_project_fk',
    }).onDelete('cascade'),
    // One quote per team member per project (human 'vendor' offers) — add-once, then modify.
    // Null-membership rows (API-fetched) are ignored here since Postgres treats NULLs as
    // distinct, so they never collide on this constraint.
    unique('uq_fab_quote_offer_member').on(t.fabQuoteId, t.quotedByMembershipId),
    // ...and one row per (org, source) among the API-fetched offers — stops two 'jlcpcb' rows in
    // the same run, which the member unique above can't (both carry a null membership).
    uniqueIndex('uq_fab_quote_offer_api_source')
      .on(t.fabQuoteId, t.quotedByOrgId, t.source)
      .where(sql`${t.quotedByMembershipId} IS NULL`),
    index('idx_fab_quote_offers_quote').on(t.fabQuoteId),
    index('idx_fab_quote_offers_quoted_by_org').on(t.quotedByOrgId),
  ],
);

/**
 * fab_quote_org_selections — tier 2. One row per quoting org per project: which of the org's own
 * member offers it forwards to the client. `unique(fab_quote_id, quoted_by_org_id)` makes "one
 * forwarded quote per org" structural; the pointer makes swapping the forwarded offer a single
 * UPDATE. The service enforces that `selected_offer_id` belongs to an offer with the SAME
 * `quoted_by_org_id` (an org forwards only its own).
 */
export const fabQuoteOrgSelections = pgTable(
  'fab_quote_org_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fabQuoteId: uuid('fab_quote_id')
      .notNull()
      .references(() => fabQuotes.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(), // denormalized
    orgId: uuid('org_id').notNull(), // the CUSTOMER org, denormalized

    // The vendor/platform org doing the forwarding, and the admin who forwarded.
    quotedByOrgId: uuid('quoted_by_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    selectedByMembershipId: uuid('selected_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // The member offer this org forwards (tier 2). Set null so removing an offer clears the
    // forward rather than blocking it.
    selectedOfferId: uuid('selected_offer_id').references(() => fabQuoteOffers.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_quote_org_selections_project_fk',
    }).onDelete('cascade'),
    // One forwarded quote per org per project.
    unique('uq_fab_quote_org_selection').on(t.fabQuoteId, t.quotedByOrgId),
    index('idx_fab_quote_org_selections_quote').on(t.fabQuoteId),
  ],
);

/**
 * fab_quote_attempts — a log of PROVIDER API calls that did NOT yield an offer, per quote run
 * (jlcpcb / nextpcb / pcbway …). Successful calls become `fab_quote_offers` rows; this table
 * exists only so the failures aren't lost: when elecbits opens their vendor portal they can see
 * every provider we asked and why it produced nothing (e.g. JLC returned no price), instead of
 * a silently missing column.
 *
 * Append-only: a re-quote adds new rows, so the history of attempts is preserved. There are no
 * price/lead-time columns on purpose — a failed call has none; the request we sent and the raw
 * response are kept for debugging and to render the failed row.
 */
export const fabQuoteAttempts = pgTable(
  'fab_quote_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fabQuoteId: uuid('fab_quote_id')
      .notNull()
      .references(() => fabQuotes.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(), // denormalized (customer project)
    orgId: uuid('org_id').notNull(), // the CUSTOMER org, denormalized (tenant scope)

    source: text('source').notNull(), // jlcpcb | nextpcb | pcbway | …
    reason: text('reason').notNull(), // why it produced no offer (e.g. no_price, http_error)

    requestParams: jsonb('request_params'), // exactly what we sent the provider
    response: jsonb('response'), // raw provider payload / error detail

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable + can only attach to a fab project (same composite-FK trick as the
    // other fab tables).
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [fabProjects.id, fabProjects.orgId],
      name: 'fab_quote_attempts_project_fk',
    }).onDelete('cascade'),
    // The portal view: a run's attempts, newest first.
    index('idx_fab_quote_attempts_quote').on(t.fabQuoteId, t.createdAt),
    index('idx_fab_quote_attempts_org').on(t.orgId),
  ],
);

export type FabQuoteRow = typeof fabQuotes.$inferSelect;
export type FabQuoteOfferRow = typeof fabQuoteOffers.$inferSelect;
export type FabQuoteOrgSelectionRow = typeof fabQuoteOrgSelections.$inferSelect;
export type FabQuoteAttemptRow = typeof fabQuoteAttempts.$inferSelect;
