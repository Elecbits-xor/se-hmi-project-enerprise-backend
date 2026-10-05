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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { assemblyQuoteSource } from './enums.js';
import { memberships, organizations } from './identity.js';
import type { QuotePackagingSnapshot } from './packaging.js';
import { assemblyProjects } from './projects.js';
import type { QuoteUomSnapshot } from './uom.js';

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
/**
 * One sub-line of an assembly offer's working, and the unit of MCMA — "PCBA, 600 boards at
 * ₹256, +15%".
 *
 * Margin and tax code live on the SUB-LINE, not on the offer. An assembly quote is not one
 * thing either: the Balwaan trace priced BOM components, bare boards and the PCBA labour in one
 * offer, three different supplies a vendor marks up differently. Before this, the only way to
 * charge a markup was to type it as its own cost line — which is exactly how "Elecbits margin
 * 15%" ended up itemised in front of the customer (note 62 §4).
 *
 * The chain, all per unit, computed on save and never accepted from the client:
 *
 *     sourcedUnitCost  ->  landedUnitCost  ->  quotedUnitPrice
 *                          (+ MCMA uplifts)    (+ margin)
 *
 * `landedUnitCost` is carried even though assembly applies no uplifts, so it always equals
 * `sourcedUnitCost` today. Assembly is domestic labour plus a blended component charge with no
 * per-MPN granularity to apply duty or freight to, so the duty block sits at zero (note 62 §2).
 * It is kept because margin attaches to the LANDED figure in every service — dropping it would
 * give assembly a different margin formula from component sourcing.
 *
 * Money is a 2dp decimal STRING, unlike the offer header's `number`: this is money inside jsonb
 * and a float would not survive the round trip exactly. The header keeps its existing `number`
 * contract, which checkout and PO/PI already read; the service computes it in paise and emits
 * it once, so nothing accumulates in floating point.
 */
export type AssemblyCostLine = {
  /** Replaces the old free-text `unitType`: a real unit from the global list, frozen. */
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
  label: string;
  quantity: number;
  /** What the vendor pays, per unit. The only money the vendor types. */
  sourcedUnitCost: string;
  /** `sourcedUnitCost` plus MCMA uplifts. Equal to it for assembly, which has none. */
  landedUnitCost: string;
  /** Markup on the landed cost, in bps (1500 = 15%). Per sub-line, not per offer. */
  marginBps: number;
  /** `round(landedUnitCost × (1 + marginBps/10000))`. The only unit figure the customer sees. */
  quotedUnitPrice: string;
  /** SAC (services) or HSN (goods) for THIS sub-line — an offer can mix both. */
  taxCode?: string | null;
  /** A one-time cost (setup, a stencil) rather than a per-unit one. Informational: the server
   *  still multiplies by quantity, so charging once means a quantity of 1. */
  amortization: boolean;
  /**
   * Free text about THIS sub-line. Called `description` rather than `note` because the offer it
   * lives under already has a `note` column of its own — two fields one word apart, at two
   * different levels, is how someone eventually writes to the wrong one.
   */
  description?: string;
};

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

    // Where the price came from. A 'vendor' row is typed by a person (membership set); a 'ghp'
    // row is automated (membership null). Defaults to 'vendor' because every offer before this
    // column was typed by a person.
    source: assemblyQuoteSource('source').notNull().default('vendor'),
    /*
     * Set only on a MIRROR: elecbits' copy, on the customer's original project, of an offer a
     * vendor forwarded on elecbits' sourcing copy. Same contract as fab: a mirror keeps an API
     * source ('ghp') and reads 'offline_vendor' for a vendor's own price. Set null rather than
     * cascade, so a mirror the customer accepted outlives its original.
     */
    sourceQuoteOfferId: uuid('source_quote_offer_id').references(
      (): AnyPgColumn => assemblyQuoteOffers.id,
      { onDelete: 'set null' },
    ),

    currency: char('currency', { length: 3 }).notNull(),
    boardsCount: integer('boards_count').notNull(), // the board qty this quote is priced for
    // Frozen line detail, Zod-validated at the boundary. AUTHORITATIVE: the two amounts below
    // are reduced from it and neither is accepted from the client. Typed now, so a mapper that
    // reaches for a field this shape does not have fails to compile instead of returning
    // `undefined` to a customer.
    costBreakdown: jsonb('cost_breakdown').$type<AssemblyCostLine[]>().notNull(),
    // Major units (rupees) as the vendor quoted — Σ quantity × quotedUnitPrice, the QUOTED
    // figure, never the sourced one. The assembly checkout contributor converts to paise when it
    // builds the order. numeric(14,2) keeps the paise. There is no tax on an assembly offer, so
    // `total_amount` equals `subtotal_amount`; both are kept because checkout and PO/PI read
    // them by name.
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull(),

    // Tax on the GRAND TOTAL, not per line — an assembly job is invoiced as a single supply
    // rather than one invoice per cost line. `taxCode` stays on each line to record WHAT is
    // supplied; this is the one rate charged on the lot. Summing a per-line tax instead would
    // add a rounding step per line and let the printed tax drift from `subtotal × rate`.
    //
    // Defaults to 0, so every offer written before this existed reads back exactly as it was
    // quoted: their `total_amount` already equalled their subtotal.
    taxRateBps: integer('tax_rate_bps').notNull().default(0),
    // `subtotal × bps/10000`, a rounded product, so it is stored rather than derived — that is
    // what keeps `total = subtotal + tax` exact addition the CHECK below can hold.
    taxAmount: numeric('tax_amount', { precision: 14, scale: 2 }).notNull().default('0'),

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
    // One automated offer per (org, source) — the member unique above can't stop two, both carry
    // a null membership. Mirrors are excluded: two offline vendors mirror as two rows on one sheet.
    uniqueIndex('uq_assembly_quote_offer_api_source')
      .on(t.assemblyQuoteId, t.quotedByOrgId, t.source)
      .where(sql`${t.quotedByMembershipId} IS NULL AND ${t.sourceQuoteOfferId} IS NULL`),
    // One mirror per original offer, so a re-forward can never add a second one.
    uniqueIndex('uq_assembly_quote_offer_source_offer').on(t.sourceQuoteOfferId),
    index('idx_assembly_quote_offers_quote').on(t.assemblyQuoteId),
    index('idx_assembly_quote_offers_quoted_by_org').on(t.quotedByOrgId),
    // A real percentage, 0–100%. It cannot tell 18 bps from a mistyped 18%, so a client must
    // always send basis points — the Zod boundary carries that half of the contract.
    check(
      'assembly_quote_offers_tax_rate_bps_range',
      sql`${t.taxRateBps} BETWEEN 0 AND 10000`,
    ),
    // The offer's total is exact addition of two stored figures, so the database holds it — on
    // the number PO/PI and checkout charge. `tax_amount` is NOT checked against `tax_rate_bps`:
    // it is a rounded product, and re-deriving it here would fail on the rounding.
    check(
      'assembly_quote_offers_total_derived',
      sql`${t.totalAmount} = ${t.subtotalAmount} + ${t.taxAmount}`,
    ),
    check(
      'assembly_quote_offers_amounts_non_negative',
      sql`${t.subtotalAmount} >= 0 AND ${t.taxAmount} >= 0 AND ${t.totalAmount} >= 0`,
    ),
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
