import { sql } from 'drizzle-orm';
import { integer } from 'drizzle-orm/pg-core';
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
import { fabQuoteSource } from './enums.js';
import { memberships, organizations } from './identity.js';
import type { QuotePackagingSnapshot } from './packaging.js';
import type { QuoteUomSnapshot } from './uom.js';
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
/**
 * One option an external board house could not take as the customer configured it.
 *
 * A price with a non-empty list is a price for a NEAR NEIGHBOUR of the board that was asked
 * for, not for that board. Providers substitute rather than refuse for anything cosmetic,
 * because refusing over a silkscreen mark loses the quote entirely — but the divergence has to
 * travel with the price, or nobody downstream can tell the two cases apart.
 *
 * Declared here rather than in the provider folder because this is the shape the OFFER stores,
 * and JLCPCB is only the first provider to write it: NextPCB and PCBWay will have their own
 * unsupported sets and the column holds one shape whichever produced it.
 */
export type ProviderAdjustment = {
  param: string;
  label: string;
  /** What the customer configured, or a marker that they configured nothing — see `kind`. */
  requested: string;
  /** Null when the option was left out entirely rather than swapped for something else. */
  applied: string | null;
  /** `omitted` / `substituted` both mean a customer choice could not be honoured. `defaulted`
   *  means there was no choice to honour and the provider demanded a value anyway. */
  kind: 'omitted' | 'substituted' | 'defaulted';
};

/**
 * One priced line of a fabrication offer, and the unit of MCMA.
 *
 * The SAME shape assembly and box build use — uom, packaging, label, quantity, the sourced ->
 * landed -> quoted chain, margin per line — plus the uplift block those two do not carry. A fab
 * line is one board: it has an HSN code, a country of origin and a single source currency, so
 * every MCMA input has a well-defined value (note 62 §2). Assembly's component cost is one
 * blended line covering hundreds of parts, which is why it gets margin only.
 *
 * `cost_breakdown` was a single keyed object — one set of named costs for the whole offer. It is
 * an ARRAY now, like the other two services, because a vendor quoting by hand has more than one
 * thing to price and a fixed set of eight names could not hold it.
 *
 * The chain, all per unit, computed on save and never accepted from the client:
 *
 *     sourcedUnitCost
 *       + freight + insurance       -> the assessable (CIF) value
 *       + anti-dumping duty         -> antiDumpingDuty % OF the assessable value
 *       + inland
 *       = landedUnitCost
 *       + margin (marginBps)        -> quotedUnitPrice
 *
 * ONE CURRENCY throughout — the offer's own. Whatever JLCPCB prices in, the uplifts are applied
 * in that same currency, so nothing here mixes monies and the chain needs no exchange rate. A
 * vendor pricing by hand quotes in our currency for that project. Converting is a separate
 * decision taken at ORDER time, at the checkout boundary that already does it, which is also the
 * only place a rate of the day can be recorded against a real transaction.
 *
 * Money is a 2dp decimal STRING: this is money inside jsonb and a float would not survive
 * multiplying and summing the lines exactly.
 */
export type FabCostLine = {
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
  label: string;
  quantity: number;
  /** What the vendor pays, per unit, in the OFFER'S currency. The only money the vendor types. */
  sourcedUnitCost: string;
  /** Per unit, in the same currency as everything else here. The CIF block. */
  freight: string;
  insurance: string;
  /**
   * Anti-dumping duty, as a RATE on the assessable value. A rate, not an amount: an amount drifts
   * from the rate that produced it the moment anything upstream changes.
   *
   * THE ONLY DUTY FABRICATION MODELS. Basic customs duty and the social welfare surcharge used to
   * sit here too and have been removed: a bare board imported for fabrication attracts
   * anti-dumping duty, and carrying two further rates that were left at zero on every real quote
   * made the form longer without making a price more accurate.
   *
   * Component sourcing keeps BCD and SWS, and that is not an inconsistency — it classifies every
   * part to an HSN code and reads both rates from `hsn_import_rules`, so they cost nothing to
   * populate and are correct per part. Fabrication has no classifier: every rate here is typed by
   * a human, so the ones it carries have to earn their place.
   *
   * Defaults to 30 on a JLCPCB-sourced line — see `fab.quote.service.ts`. A vendor pricing by
   * hand states their own.
   */
  antiDumpingDuty: number;
  /** Inland freight and handling this side of the border, per unit. */
  inland: string;
  /** The whole chain above, per unit. Derived. */
  landedUnitCost: string;
  /** Markup on the LANDED cost, in bps (1500 = 15%). Per line. */
  marginBps: number;
  /** `round(landedUnitCost × (1 + marginBps/10000))`. The only unit figure the customer sees. */
  quotedUnitPrice: string;
  /** HSN (goods) or SAC (services) for THIS line. */
  taxCode?: string | null;
  amortization: boolean;
  description?: string;
};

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
    // Where the price came from: an API provider ('jlcpcb'), 'vendor' for an org's own submitted
    // price, or 'offline_vendor' for a mirror. An enum so a misspelt source is refused by the
    // database; a new provider is a FAB_QUOTE_PROVIDERS entry plus a migration. A 'vendor' row is
    // authored by a person (membership set); an API row is automated (membership null).
    source: fabQuoteSource('source').notNull(),
    /*
     * Set only on a MIRROR: elecbits' copy, on the customer's original project, of an offer a
     * vendor forwarded on elecbits' sourcing copy. It points at that vendor's offer, so elecbits'
     * vendor side lists every price its own customer side received as an ordinary elecbits offer,
     * and forwarding one still traces back to who actually quoted it. A mirror keeps the original's
     * `source` for an API provider ('jlcpcb') and reads 'offline_vendor' for a vendor's own price.
     *
     * Set null rather than cascade: a mirror the customer has accepted must outlive its original.
     */
    sourceQuoteOfferId: uuid('source_quote_offer_id').references(
      (): AnyPgColumn => fabQuoteOffers.id,
      { onDelete: 'set null' },
    ),
    // The API exchange, frozen for reproducibility/debugging — API-sourced rows only; NULL on a
    // 'vendor'-submitted price. `requestParams` is exactly what we sent; `response` is the
    // provider's raw payload as received.
    requestParams: jsonb('request_params'),
    response: jsonb('response'),
    /*
     * What the provider could not take as the customer configured it.
     *
     * A provider substitutes rather than refuses for anything cosmetic — refusing over a
     * silkscreen mark loses the whole quote, which is exactly what this integration did for
     * seven attempts and zero offers. So the price stands, and this records what it is a price
     * FOR: an empty list means the board asked for, a non-empty one means a near neighbour.
     *
     * Vendor-side only. It never reaches the customer: they see one price from Elecbits, not
     * that it was sourced from a board house that would not do the 3oz copper.
     */
    providerAdjustments: jsonb('provider_adjustments').$type<ProviderAdjustment[]>(),

    currency: char('currency', { length: 3 }).notNull(),
    // The priced lines. AUTHORITATIVE: every amount below is reduced from it and none is
    // accepted from the client. Typed, so a mapper reaching for a field this shape does not
    // have fails to compile rather than handing a client `undefined`.
    costBreakdown: jsonb('cost_breakdown').$type<FabCostLine[]>().notNull(),
    // Major units (rupees) as the vendor quoted — Σ quantity × unitCost. The fab checkout
    // contributor converts to paise when it builds the order. numeric(14,2) keeps the paise.
    subtotalAmount: numeric('subtotal_amount', { precision: 14, scale: 2 }).notNull(),

    // Tax on the GRAND TOTAL, not per line — a fabrication job is invoiced as a single supply,
    // exactly as assembly and box build are. `taxCode` stays on each line to record WHAT is
    // supplied. Summing a per-line tax instead would add a rounding step per line and let the
    // printed tax drift from `subtotal × rate`.
    //
    // Defaults to 0 so every offer written before this reads back as it was quoted; the GST
    // those carry is inside `total_amount` already.
    taxRateBps: integer('tax_rate_bps').notNull().default(0),
    // `subtotal × bps/10000`, a rounded product, so it is stored rather than derived — that is
    // what keeps the total exact addition the CHECK can hold.
    taxAmount: numeric('tax_amount', { precision: 14, scale: 2 }).notNull().default('0'),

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
    // the same run, which the member unique above can't (both carry a null membership). Mirrors
    // are excluded: two offline vendors mirror as two elecbits 'offline_vendor' rows on one sheet.
    uniqueIndex('uq_fab_quote_offer_api_source')
      .on(t.fabQuoteId, t.quotedByOrgId, t.source)
      .where(sql`${t.quotedByMembershipId} IS NULL AND ${t.sourceQuoteOfferId} IS NULL`),
    // One mirror per original offer, so a re-forward can never add a second one.
    uniqueIndex('uq_fab_quote_offer_source_offer').on(t.sourceQuoteOfferId),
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
    // What the mapper had to change before sending — recorded even on a failure, because the
    // substitutions are often the context for why the provider then refused.
    providerAdjustments: jsonb('provider_adjustments').$type<ProviderAdjustment[]>(),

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
