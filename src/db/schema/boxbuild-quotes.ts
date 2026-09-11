import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  char,
  check,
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
import { boxBuildLineKind } from './enums.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

/**
 * Box build quoting. Box build is the first COMPOSITE service: one project
 * whose quote bundles component procurement, fabrication and assembly with five categories
 * no other service sells. The three-tier selection is inherited unchanged from assembly and
 * component sourcing — every "which one is chosen" is a single FK pointer, so exactly-one is
 * structural rather than an `is_selected` flag that can be true on two rows:
 *
 *   1. offer         — one priced quote by one person (a membership); many per project.
 *   2. org selection — a quoting org forwards ONE of its members' offers to the customer.
 *   3. client accept — the customer accepts ONE forwarded submission
 *                      (boxbuild_quotes.accepted_org_selection_id).
 *
 * The sheet, offer and org-selection tables denormalize the CUSTOMER `org_id` and composite-FK
 * `(project_id, org_id)` to boxbuild_projects(id, org_id), so the tenant is unfalsifiable AND a
 * quote can only attach to a box build project. `boxbuild_quote_lines` does not: a line is only
 * ever read through its offer, and reaches its tenant through `offer_id`.
 *
 * The ONE departure from assembly and fab: a price is attached to a LINE, not to the offer.
 * The eight categories are a closed set (a pg enum), each priced and margined on its own, and
 * each non-zero row becomes an `order_items` row — a breakdown that maps 1:1 onto real billing
 * lines should be real rows.
 *
 * Money is major units, `numeric(14,2)` rupees, matching fab and assembly rather than
 * `order_items`' bigint paise; the checkout contributor is the single conversion boundary and
 * `numeric` is exact decimal, so `× 100` there is lossless.
 */

/**
 * One sub-line of a category's cost — "SMD, 1000 boards at ₹500". Keys match assembly's cost
 * lines (`unitType`, `label`, `quantity`, `unitCost`, `amortization`) so the two breakdowns read
 * alike. `cost_amount` is Σ `quantity × unitCost` over these; margin applies to that sum, not
 * here, because the vendor negotiates markup per CATEGORY. The per-sub-line total the sheet shows
 * is exactly `quantity × unitCost`, so it is displayed, never stored.
 *
 * `unitCost` is a 2dp decimal STRING, unlike assembly's number: this is money inside jsonb, and a
 * float would not survive the round trip exactly. `amortization` marks a ONE-TIME cost (tooling,
 * an NRE charge) rather than a per-unit one; the service that reduces the breakdown owns what
 * that does to the sum. `unitType` stays a loose string because the allowed set is a UI concern
 * the Zod boundary owns — narrow it to a union once that list is settled.
 */
export type QuoteCostLine = {
  unitType: string;
  label: string;
  quantity: number;
  unitCost: string;
  amortization: boolean;
  note?: string;
};

/**
 * boxbuild_quotes — the parent quote sheet, one per box build project. Holds the client's
 * final accept (tier 3). `accepted_org_selection_id` points at an ORG SELECTION (a forwarded
 * submission), not a raw offer, so the client can only accept something an org forwarded.
 */
export const boxbuildQuotes = pgTable(
  'boxbuild_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (project owner), denormalized

    // Tier 3: the forwarded submission the client accepted. Circular FK -> the org-selection
    // table below; set null so removing a submission clears the accept rather than blocking it.
    acceptedOrgSelectionId: uuid('accepted_org_selection_id').references(
      (): AnyPgColumn => boxbuildQuoteOrgSelections.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_quotes_project_fk',
    }).onDelete('cascade'),
    // One quote sheet per project — get-or-created on the first offer; also closes the
    // concurrent-create race.
    unique('uq_boxbuild_quotes_project').on(t.projectId),
    index('idx_boxbuild_quotes_org').on(t.orgId),
  ],
);

/**
 * boxbuild_quote_offers — tier 1. One priced quote by one team member. `quoted_by_org_id` is
 * the VENDOR/PLATFORM org that authored it (durable, for grouping + the org-selection to
 * reference); `quoted_by_membership_id` is the person (set null on delete — a departed
 * member's quote is orphaned, not deleted). Uniqueness keys on the member: one quote per
 * person, add-once then modify.
 *
 * All three amounts are DERIVED from the lines and never accepted from the client — the rule
 * fab and assembly already follow (`priceFabOffer` is the reference). They are stored rather
 * than computed on read because an accepted quote must reproduce the number the customer
 * agreed to, even if a line is later edited.
 */
export const boxbuildQuoteOffers = pgTable(
  'boxbuild_quote_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boxbuildQuoteId: uuid('boxbuild_quote_id')
      .notNull()
      .references(() => boxbuildQuotes.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(), // denormalized (customer project)
    orgId: uuid('org_id').notNull(), // the CUSTOMER org, denormalized

    // The selling-side org and person who authored this quote.
    quotedByOrgId: uuid('quoted_by_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    quotedByMembershipId: uuid('quoted_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // One currency per offer, covering all eight lines, so a mixed-currency quote is
    // impossible by construction rather than by rule. Nothing pins box build to USD — unlike
    // component sourcing it has no API-sourced prices.
    currency: char('currency', { length: 3 }).notNull(),

    /**
     * The basis this quote was priced against: a quote is only valid for the quantity and the
     * product it was written for, so a later change to the project reads as a DIFFERENT basis
     * rather than silently revaluing a stored total. `boards_count` matters more here than
     * elsewhere because the three per-board categories roll up into one line each, whose
     * `cost_amount` is the sum across boards.
     */
    totalUnits: integer('total_units').notNull(),
    boardsCount: integer('boards_count').notNull(),

    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull(), // Σ line total_amount (each already cost + margin)
    // Tax on the GRAND TOTAL, not per line — one rate for the whole box build, because it is
    // invoiced as a single supply rather than eight. `tax_code` stays on each line to record
    // what is supplied. `tax_amount` is `subtotal × bps/10000`, a rounded product, so it is
    // stored beside the rate rather than checked against it — the same reason `margin_amount` is.
    taxRateBps: integer('tax_rate_bps').notNull().default(0),
    taxAmount: numeric('tax_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(), // subtotal + tax
    // No CGST/SGST/IGST breakdown here. That split follows the place of supply, which is fixed by
    // the billing details at order time, so it is stored once on `orders.tax_summary` /
    // `order_items.tax_components` rather than guessed on the quote and kept in step with
    // `tax_amount` by hand.
    note: text('note'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_quote_offers_project_fk',
    }).onDelete('cascade'),
    // One quote per team member per project — add-once, then modify. Null membership (a
    // departed member) is ignored by the unique index, so it never blocks a new quote.
    unique('uq_boxbuild_quote_offer_member').on(
      t.boxbuildQuoteId,
      t.quotedByMembershipId,
    ),
    // The basis has to be positive to mean anything; a quote priced for zero units is not a
    // quote. The real bound on `boards_count` is MAX_BOX_BUILD_BOARDS, enforced at the Zod
    // boundary against the project's own value — this only keeps nonsense out of the table.
    check(
      'boxbuild_quote_offers_basis_positive',
      sql`${t.totalUnits} > 0 AND ${t.boardsCount} > 0`,
    ),
    // Basis points, so 1800 is 18%. The bounds keep the rate a real percentage (0–100%). They do
    // NOT catch a rate sent in percent — 18 is a valid 0.18% — so the API contract, not this
    // CHECK, is what keeps clients sending basis points.
    check(
      'boxbuild_quote_offers_tax_rate_bps_range',
      sql`${t.taxRateBps} BETWEEN 0 AND 10000`,
    ),
    // The sheet's total is exact addition of two stored figures, so the database holds it — the
    // same guarantee a line gets for cost + margin, on the number PO/PI and checkout charge.
    // `tax_amount` is NOT checked against `tax_rate_bps`: it is a rounded product.
    check(
      'boxbuild_quote_offers_total_derived',
      sql`${t.totalAmount} = ${t.subtotalAmount} + ${t.taxAmount}`,
    ),
    check(
      'boxbuild_quote_offers_amounts_non_negative',
      sql`${t.subtotalAmount} >= 0 AND ${t.taxAmount} >= 0 AND ${t.totalAmount} >= 0`,
    ),
    index('idx_boxbuild_quote_offers_quote').on(t.boxbuildQuoteId),
    index('idx_boxbuild_quote_offers_quoted_by_org').on(t.quotedByOrgId),
  ],
);

/**
 * boxbuild_quote_lines — the eight categories, one row each, per offer.
 *
 * A line is COST + MARGIN and nothing else: per category a set of sub-lines, their sum, a
 * markup, a total. No discount, and no per-line tax — that is one figure on the offer's grand
 * total. `order_items` is where a line acquires a rate, an amount and a component split,
 * because that is the row an invoice is printed from. The cost of that: one sheet-level rate
 * cannot describe eight categories once two of them stop attracting the same rate (the goods vs
 * services split `tax_code` records), so the day that happens per-line tax comes back here —
 * `tax_code` staying on the row keeps it a migration and not a redesign.
 *
 * A LINE ROW IS WRITTEN WHEN ITS CATEGORY IS SAVED — one category at a time — and an offer can
 * only be forwarded once all eight exist. So a stored zero means "priced at nothing" while an
 * absent row means "not priced yet", and the customer's sheet shows the difference. Checkout
 * skips the zero rows.
 *
 * THERE IS NO `board_index`. Three `pcbFabrication` requirement sections still produce ONE
 * `pcb_fabrication` line, whose `cost_amount` sums across boards and whose `cost_breakdown`
 * carries the per-board working as sub-lines — a board is an internal decomposition of one
 * deliverable, which is also why the line does not point at a `fab_projects` row.
 * If per-board pricing is ever needed, the breakdown holds the numbers to split on.
 */
export const boxbuildQuoteLines = pgTable(
  'boxbuild_quote_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => boxbuildQuoteOffers.id, { onDelete: 'cascade' }),

    lineKind: boxBuildLineKind('line_kind').notNull(),

    // Cost before margin: Σ `quantity × unitCost` over `cost_breakdown`. There is no
    // `quantity`/`unit_amount` on this row on purpose — a category is not priced by one quantity
    // at one rate (the sheet prices 1000 SMD boards beside 100 resistors), so the basis is per
    // SUB-LINE and any header pair would be a blend of rates, not a unit price.
    costAmount: numeric('cost_amount', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),

    // Markup ON COST in bps (1000 = 10%), so `margin_amount = cost × bps/10000`. A markup, not a
    // gross-margin percentage: 100% means the customer pays twice cost, which is ordinary here —
    // hence no upper bound, unlike a tax rate.
    marginBps: integer('margin_bps').notNull().default(0),

    // The margin in money — what the sheet shows the vendor on its own line. Stored rather than
    // derived because `cost × bps/10000` is a rounded product; keeping it leaves `total_amount`
    // as exact addition, which a CHECK can hold.
    marginAmount: numeric('margin_amount', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),

    // `cost_amount + margin_amount`. No default, unlike its two operands: a total is always
    // computed, and a silent 0 is the one value a bad insert should not be able to mean.
    totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),

    // HSN or SAC — `component_procurement` supplies GOODS and carries an HSN code, the other
    // seven carry SAC codes. Kept despite there being no per-line tax: it declares WHAT IS
    // SUPPLIED, only the quoting vendor knows it, and checkout needs it for
    // `order_items.tax_code`.
    taxCode: text('tax_code'),

    // The working behind `cost_amount`: this category's sub-lines, Zod-validated at the boundary.
    // jsonb rather than a child table, unlike the categories themselves, because a sub-line does
    // not become an `order_items` row — the CATEGORY is the billing line — and this is how fab
    // and assembly already store their working. AUTHORITATIVE when present: `cost_amount` is
    // reduced from it and never accepted from the client. Nullable, because a vendor quoting ₹0
    // for five of eight categories should not have to justify each zero.
    costBreakdown: jsonb('cost_breakdown').$type<QuoteCostLine[]>(),
    note: text('note'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A category appears exactly once per offer. Together with the enum, this is what makes
    // "eight rows, no more, no duplicates" structural rather than a service-layer promise.
    // It leads with `offer_id`, so it also serves the only read there is — one offer's lines.
    unique('uq_boxbuild_quote_lines_offer_kind').on(t.offerId, t.lineKind),

    // The arithmetic as a constraint rather than a convention, so a hand-written UPDATE or a
    // future second writer cannot leave a sheet whose printed lines disagree with its printed
    // total. `margin_amount` is deliberately NOT checked against `margin_bps` — it is a rounded
    // product, and pinning rounding in a CHECK would make the constraint the definition of a
    // paisa.
    check(
      'boxbuild_quote_lines_amounts_non_negative',
      sql`${t.costAmount} >= 0 AND ${t.marginAmount} >= 0 AND ${t.totalAmount} >= 0`,
    ),
    check(
      'boxbuild_quote_lines_total_derived',
      sql`${t.totalAmount} = ${t.costAmount} + ${t.marginAmount}`,
    ),
    // Floor only: 100% markup (10000) is ordinary, but a negative markup is a discount, which
    // this schema deliberately does not model.
    check('boxbuild_quote_lines_margin_non_negative', sql`${t.marginBps} >= 0`),
  ],
);

/**
 * boxbuild_quote_org_selections — tier 2. One row per quoting org per project: which of the
 * org's own member offers it forwards to the client. `unique(boxbuild_quote_id,
 * quoted_by_org_id)` makes "one forwarded quote per org" structural; the pointer makes
 * swapping the forwarded offer a single UPDATE. The service enforces that `selected_offer_id`
 * belongs to an offer with the SAME `quoted_by_org_id` (an org forwards only its own).
 */
export const boxbuildQuoteOrgSelections = pgTable(
  'boxbuild_quote_org_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boxbuildQuoteId: uuid('boxbuild_quote_id')
      .notNull()
      .references(() => boxbuildQuotes.id, { onDelete: 'cascade' }),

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
    selectedOfferId: uuid('selected_offer_id').references(() => boxbuildQuoteOffers.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_quote_org_selections_project_fk',
    }).onDelete('cascade'),
    // One forwarded quote per org per project.
    unique('uq_boxbuild_quote_org_selection').on(t.boxbuildQuoteId, t.quotedByOrgId),
    index('idx_boxbuild_quote_org_selections_quote').on(t.boxbuildQuoteId),
  ],
);

export type BoxBuildQuoteRow = typeof boxbuildQuotes.$inferSelect;
export type BoxBuildQuoteOfferRow = typeof boxbuildQuoteOffers.$inferSelect;
export type BoxBuildQuoteLineRow = typeof boxbuildQuoteLines.$inferSelect;
export type BoxBuildQuoteOrgSelectionRow = typeof boxbuildQuoteOrgSelections.$inferSelect;
