import {
  type AnyPgColumn,
  char,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { assemblyProjects } from './projects.js';

/**
 * Assembly quoting (see docs/14). The selling side (platform staff, vendor orgs) quotes a
 * customer's assembly project; the chosen quote's amount is what the assembly checkout charges
 * (replacing the placeholder in assembly.checkout.ts). Modelled on the component-sourcing quote
 * pattern (quotes.ts): every "which one is chosen" is a single FK pointer, so exactly-one is
 * structural, not an `is_selected` flag to flip on two rows.
 *
 * The selection is THREE tiers:
 *   1. offer            — one priced quote by one person (a membership); many per project.
 *   2. org selection    — a quoting org's admin forwards ONE of its members' offers to client.
 *   3. client accept    — the customer accepts ONE forwarded submission (assembly_quotes.
 *                         accepted_org_selection_id).
 *
 * Money is integer minor units (bigint), like orders/payments. Every table denormalizes the
 * CUSTOMER `org_id` and composite-FKs `(project_id, org_id)` to assembly_projects(id, org_id),
 * so the tenant is unfalsifiable AND the quote can only attach to an assembly project.
 */

/**
 * assembly_quotes — the parent quote sheet, one per assembly project. Holds the client's
 * final accept (tier 3). `accepted_org_selection_id` points at an ORG SELECTION (a forwarded
 * submission), not a raw offer, so the client can only accept something an org forwarded.
 */
export const assemblyQuotes = pgTable(
  'assembly_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (project owner), denormalized

    // Tier 3: the forwarded submission the client accepted. Circular FK -> the org-selection
    // table below; set null so removing a submission clears the accept rather than blocking it.
    acceptedOrgSelectionId: uuid('accepted_org_selection_id').references(
      (): AnyPgColumn => assemblyQuoteOrgSelections.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [assemblyProjects.id, assemblyProjects.orgId],
      name: 'assembly_quotes_project_fk',
    }).onDelete('cascade'),
    // One quote sheet per project — get-or-created on the first offer; also closes the
    // concurrent-create race.
    unique('uq_assembly_quotes_project').on(t.projectId),
    index('idx_assembly_quotes_org').on(t.orgId),
  ],
);

/**
 * assembly_quote_offers — tier 1. One priced quote by one team member. `quoted_by_org_id` is
 * the VENDOR/PLATFORM org that authored it (durable, for grouping + the org-selection to
 * reference); `quoted_by_membership_id` is the person (set null on delete — a departed
 * member's quote is orphaned, not deleted). Uniqueness keys on the member: one quote per
 * person, add-once then modify.
 */
export const assemblyQuoteOffers = pgTable(
  'assembly_quote_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assemblyQuoteId: uuid('assembly_quote_id')
      .notNull()
      .references(() => assemblyQuotes.id, { onDelete: 'cascade' }),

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

    currency: char('currency', { length: 3 }).notNull(),
    boardsCount: integer('boards_count').notNull(), // the board qty this quote is priced for
    costBreakdown: jsonb('cost_breakdown').notNull(), // frozen line detail, Zod-validated
    // Major units (rupees) as the vendor quoted — Σ quantity × unitCost. The assembly checkout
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
      foreignColumns: [assemblyProjects.id, assemblyProjects.orgId],
      name: 'assembly_quote_offers_project_fk',
    }).onDelete('cascade'),
    // One quote per team member per project — add-once, then modify. Null membership (a
    // departed member) is ignored by the unique index, so it never blocks a new quote.
    unique('uq_assembly_quote_offer_member').on(
      t.assemblyQuoteId,
      t.quotedByMembershipId,
    ),
    index('idx_assembly_quote_offers_quote').on(t.assemblyQuoteId),
    index('idx_assembly_quote_offers_quoted_by_org').on(t.quotedByOrgId),
  ],
);

/**
 * assembly_quote_org_selections — tier 2. One row per quoting org per project: which of the
 * org's own member offers it forwards to the client. `unique(assembly_quote_id,
 * quoted_by_org_id)` makes "one forwarded quote per org" structural; the pointer makes
 * swapping the forwarded offer a single UPDATE. The service enforces that `selected_offer_id`
 * belongs to an offer with the SAME `quoted_by_org_id` (an org forwards only its own).
 */
export const assemblyQuoteOrgSelections = pgTable(
  'assembly_quote_org_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assemblyQuoteId: uuid('assembly_quote_id')
      .notNull()
      .references(() => assemblyQuotes.id, { onDelete: 'cascade' }),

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
    selectedOfferId: uuid('selected_offer_id').references(() => assemblyQuoteOffers.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [assemblyProjects.id, assemblyProjects.orgId],
      name: 'assembly_quote_org_selections_project_fk',
    }).onDelete('cascade'),
    // One forwarded quote per org per project.
    unique('uq_assembly_quote_org_selection').on(t.assemblyQuoteId, t.quotedByOrgId),
    index('idx_assembly_quote_org_selections_quote').on(t.assemblyQuoteId),
  ],
);

export type AssemblyQuoteRow = typeof assemblyQuotes.$inferSelect;
export type AssemblyQuoteOfferRow = typeof assemblyQuoteOffers.$inferSelect;
export type AssemblyQuoteOrgSelectionRow = typeof assemblyQuoteOrgSelections.$inferSelect;
