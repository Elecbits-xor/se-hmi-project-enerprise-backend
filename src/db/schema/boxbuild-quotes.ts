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
import type { BoxBuildLineKind } from '../../shared/constants/constants.js';
import { boxBuildLineKind } from './enums.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';
import type { QuotePackagingSnapshot } from './packaging.js';
import type { QuoteUomSnapshot } from './uom.js';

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
 * One sub-line of a category's cost, and the unit of MCMA — "SMD, 1000 boards at ₹500, +17%".
 *
 * Margin, tax code and the priced outcome all live HERE rather than on the category, because a
 * category is not one thing: `component_procurement` covers a connector and an MCU with
 * different HSN codes and different markups. `boxbuild_quote_lines.margin_bps` and `.tax_code`
 * were dropped when this moved down (note 62).
 *
 * The chain, all per unit, computed on save and never accepted from the client:
 *
 *     sourcedUnitCost  ->  landedUnitCost  ->  quotedUnitPrice
 *                          (+ MCMA uplifts)    (+ margin)
 *
 * `landedUnitCost` is carried even though box build applies no uplifts, so it always equals
 * `sourcedUnitCost` today. It is kept because margin attaches to the LANDED figure in every
 * service (note 62 §1) — dropping it here would give box build a different margin formula from
 * component sourcing, and `component_procurement` is the one category expected to grow real
 * uplifts later.
 *
 * Money is a 2dp decimal STRING, unlike assembly's number: this is money inside jsonb and a
 * float would not survive the round trip exactly. `amortization` marks a ONE-TIME cost (tooling,
 * an NRE charge) rather than a per-unit one. `unitType` stays a loose string because the allowed
 * set is a UI concern the Zod boundary owns — narrow it to a union once that list is settled.
 */
export type QuoteCostLine = {
  /** Replaces the old free-text `unitType`: a real unit from the global list, frozen. */
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
  label: string;
  quantity: number;
  /** What the vendor pays, per unit. The only money the vendor types. */
  sourcedUnitCost: string;
  /** `sourcedUnitCost` plus MCMA uplifts. Equal to it for box build, which has none. */
  landedUnitCost: string;
  /** Markup on the landed cost, in bps (1700 = 17%). Per sub-line, not per category. */
  marginBps: number;
  /** `round(landedUnitCost × (1 + marginBps/10000))`. The only unit figure the customer sees. */
  quotedUnitPrice: string;
  /** HSN (goods) or SAC (services) for THIS sub-line — a category can mix both. */
  taxCode?: string | null;
  amortization: boolean;
  /**
   * Free text about THIS sub-line. Called `description` rather than `note` because the category
   * row it lives under already has a `note` column of its own — two fields one word apart, at
   * two different levels, is how someone eventually writes to the wrong one.
   */
  description?: string;
};

/**
 * What a customer is shown beside an offer that was priced from costing sheets
 * (`boxbuild_quote_offers.client_terms`): per SKU its unit price, its eight category prices, the
 * contract value and its NRE, plus the commercial terms the vendor sent with it.
 *
 * Money is a 2dp decimal STRING in the offer's currency, worked out by the same rule that wrote
 * the offer's lines, so the two agree to the paisa. It holds prices only — no cost, overhead or
 * margin is ever written here — and the customer still reads it through an allowlisted schema,
 * so a field added to this type stays private until someone publishes it on purpose. `sentAt`
 * is one such private field: the vendor's own record of when the quote went out.
 */
export type BoxBuildClientTerms = {
  source: 'costing';
  sentAt: string;
  sheets: {
    sheetId: string;
    revision: number;
    skuCode: string;
    title: string;
    volume: number;
    unitPrice: string;
    categoryPrices: Record<BoxBuildLineKind, string>;
    contractValue: string;
    nre: { item: string; amount: string; status: string }[];
    nreTotal: string;
  }[];
  currency: string;
  validUntil: string;
  paymentTerms: string;
  deliveryTerms: string;
  leadTime: string;
  assumptions: string[];
  openItems: { item: string; type: string; action: string }[];
  note: string | null;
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
     * `total_sourced_cost` is the sum across boards.
     */
    totalUnits: integer('total_units').notNull(),
    boardsCount: integer('boards_count').notNull(),

    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull(), // Σ line total_quoted_amount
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

    // Set when the offer was written from costing sheets ("Send to client"), null when it was
    // priced by hand. A hand edit of the lines clears it, so it never describes lines the offer
    // no longer has.
    clientTerms: jsonb('client_terms').$type<BoxBuildClientTerms>(),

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
    // same guarantee a line gets for landed + margin, on the number PO/PI and checkout charge.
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
 * `pcb_fabrication` line, whose `total_sourced_cost` sums across boards and whose `cost_breakdown`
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

    // The three amounts follow the sub-line chain, so a reader never has to ask which side of
    // the markup a figure is on: sourced is what we PAY, landed adds the MCMA uplifts, quoted is
    // what the customer is CHARGED. Only the last one crosses the org boundary.
    //
    // Σ `quantity × sourcedUnitCost` over `cost_breakdown`. There is no `quantity`/`unit_amount`
    // on this row on purpose — a category is not priced by one quantity at one rate (the sheet
    // prices 1000 SMD boards beside 100 resistors), so the basis is per SUB-LINE and any header
    // pair would be a blend of rates, not a unit price.
    totalSourcedCost: numeric('total_sourced_cost', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),

    // Σ `quantity × landedUnitCost`. Equal to `total_sourced_cost` for box build, which applies
    // no uplifts — carried anyway because margin attaches to the LANDED figure in every service
    // (note 62 §2), and the CHECK below is only correct when it is present.
    totalLandedCost: numeric('total_landed_cost', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),

    // The margin in money, as the RESIDUAL `total_quoted_amount − total_landed_cost`, because
    // markup is applied per sub-line unit rather than to this category's summed cost. A residual
    // rather than its own rounded product is what keeps the CHECK below exact. There is no
    // `margin_bps` beside it: the rate is per sub-line, inside `cost_breakdown`.
    totalMargin: numeric('total_margin', { precision: 14, scale: 2 })
      .notNull()
      .default('0'),

    // Σ `quantity × quotedUnitPrice`. An AMOUNT, not a cost — it is what the buyer pays, and
    // naming it a cost is how the seller's buy price and the customer's price get confused for
    // each other. No default, unlike its operands: a total is always computed, and a silent 0 is
    // the one value a bad insert should not be able to mean.
    totalQuotedAmount: numeric('total_quoted_amount', {
      precision: 14,
      scale: 2,
    }).notNull(),

    // The working behind all three amounts: this category's sub-lines, Zod-validated at the
    // boundary. jsonb rather than a child table, unlike the categories themselves, because a
    // sub-line does not become an `order_items` row, and this is how fab and assembly already
    // store their working. AUTHORITATIVE when present: every amount above is reduced from it and
    // none is accepted from the client. Nullable, because a vendor quoting ₹0 for five of eight
    // categories should not have to justify each zero.
    //
    // It now also carries the per-sub-line margin and tax code — see `QuoteCostLine`.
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
      sql`${t.totalSourcedCost} >= 0 AND ${t.totalLandedCost} >= 0 AND ${t.totalMargin} >= 0 AND ${t.totalQuotedAmount} >= 0`,
    ),
    // Margin attaches to the LANDED cost, not the sourced one. The old form
    // (`total = cost + margin`) happened to hold only because box build has no uplifts; it would
    // have become false by the size of the duty the moment one was added. This states the
    // relationship that is true for every service.
    check(
      'boxbuild_quote_lines_total_derived',
      sql`${t.totalQuotedAmount} = ${t.totalLandedCost} + ${t.totalMargin}`,
    ),
    // Landed is sourced plus uplifts, so it can never be the smaller of the two.
    check(
      'boxbuild_quote_lines_landed_covers_sourced',
      sql`${t.totalLandedCost} >= ${t.totalSourcedCost}`,
    ),
    // There is no `margin_bps >= 0` CHECK any more: the rate moved into `cost_breakdown`, so
    // the floor is now a Zod rule on the sub-line rather than a database one. A guarantee moved
    // from Postgres to the application — deliberate, and the reason the amounts above are still
    // columns with a CHECK of their own.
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
