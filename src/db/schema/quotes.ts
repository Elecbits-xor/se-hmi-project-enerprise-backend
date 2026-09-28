import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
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
import { DEFAULT_ENRICHMENT_STATUS } from '../../shared/constants/constants.js';
import { bomFiles } from './bom.js';
import { components } from './components.js';
import { enrichmentStatus, offerFlag, offerReason, offerSource } from './enums.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * The quoting flow, in tiers: a parsed BOM line -> the quote line that records the customer's
 * acceptance -> the frozen candidate offers -> the per-org forwards that decide which of those
 * offers the customer ever sees.
 *
 *   bom_line_items          one parsed BOM row
 *   bom_quote_lines         the customer's ACCEPTED forward for that row (tier 3)
 *   bom_quote_offers        every frozen candidate price, from an API or a vendor (tier 1)
 *   bom_quote_org_selections  what each org FORWARDS for that row (tier 2)
 *
 * The four form a reference cycle (line -> selection -> offer -> line), so they live together
 * here and the back-references are annotated `AnyPgColumn` to break it.
 */

/**
 * bom_line_items — one parsed row of an uploaded BOM.
 *
 * The join between a BOM and the global catalog: each line carries the MPN exactly
 * as typed (`raw_mpn`, always kept so an unresolved line stays visible/editable on
 * the quote screen) and, once a source confirms the part is real, a FK to the
 * shared `components` row. A fake / not-found MPN keeps `component_id = NULL` and is
 * never promoted to `components`.
 *
 * Anchored on the BOM FILE, not the project (a project has many files). org_id and
 * project_id are denormalized from bom_files so tenant-scoped and per-project
 * progress queries don't have to join up through the file every time.
 *
 * enrichment_status is the line's lifecycle state and IS the work queue — a worker
 * claims `pending` rows (SELECT ... FOR UPDATE SKIP LOCKED), flips them to
 * `fetching`, and settles them:
 *   pending    — queued, not yet claimed (freshly materialized, or awaiting retry)
 *   fetching   — a worker owns it right now (lets a crash-safety sweep reclaim stale ones)
 *   sourced    — a source confirmed + priced it; component_id is set
 *   no_source  — every source returned a definitive "no such part" (fake/typo) — don't retry
 *   failed     — a transient error (API down/timeout); `error` holds why — safe to retry
 * `last_enriched_at` is set on every terminal outcome, so it doubles as the
 * freshness anchor and the retry gate (don't re-hit APIs within a TTL).
 */
export const bomLineItems = pgTable(
  'bom_line_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bomFileId: uuid('bom_file_id')
      .notNull()
      .references(() => bomFiles.id, { onDelete: 'cascade' }),

    // Denormalized from bom_files for cheap scoping / progress counts.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The project supertype, not a specific kind: a line belongs to whichever
    // project claimed its BOM, and the enrichment worker doesn't care which kind
    // that is (it resolves boards_count from the detail tables by this id).
    projectId: uuid('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),

    // NULL until a source confirms the MPN is a real part.
    componentId: uuid('component_id').references(() => components.id, {
      onDelete: 'set null',
    }),

    // The line's 0-based position in the BOM file, so quotations render in BOM
    // order (batch-inserted rows share created_at, so it can't be the sort key).
    position: integer('position').notNull().default(0),
    rawMpn: text('raw_mpn').notNull(), // MPN as typed on the BOM — kept regardless of match
    manufacturerHint: text('manufacturer_hint'), // optional maker from the BOM, disambiguates same-MPN parts
    descriptionHint: text('description_hint'), // the BOM's own description — helps match, and shown on no_source lines
    designatorHint: text('designator_hint'), // the BOM's reference designators (e.g. "R1, R2"), merged across duplicate MPNs
    quantity: integer('quantity').notNull(), // required for this line — from the BOM; lines without a qty aren't enqueued

    // Enrichment lifecycle + work-queue state (see header). A DB enum — the set is
    // fixed: pending | fetching | sourced | no_source | failed.
    enrichmentStatus: enrichmentStatus('enrichment_status')
      .notNull()
      .default(DEFAULT_ENRICHMENT_STATUS),
    error: text('error'), // failure reason when enrichment_status = 'failed'
    // Retry accounting: bumped on each fetch attempt. Once it reaches the worker's
    // cap the line settles 'failed' instead of re-queueing — poison-row guard.
    attempts: integer('attempts').notNull().default(0),
    lastEnrichedAt: timestamp('last_enriched_at', { withTimezone: true }), // freshness + retry gate

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_bom_line_items_component').on(t.componentId),
    index('idx_bom_line_items_org').on(t.orgId),
    // Per-file quotations screen: progress rollups (count by status) and the
    // settled-lines delta both scope by bom_file_id, so index it with the status.
    // (Also serves plain bom_file_id lookups as the leftmost prefix.)
    index('idx_bom_line_items_file_status').on(t.bomFileId, t.enrichmentStatus),
    // Worker claim scan: partial index over just the queue (pending rows), so it
    // stays tiny as lines settle out of 'pending'.
    index('idx_bom_line_items_claim')
      .on(t.createdAt)
      .where(sql`${t.enrichmentStatus} = 'pending'`),
  ],
);

/**
 * bom_quote_lines — the connecting row for one BOM line inside a quote.
 *
 * It holds the line's CHOICE, not the price data: the candidate offers (frozen
 * API/vendor data) live in bom_quote_offers, one row each, and this row points at
 * the winner via `selected_offer_id`. Keeping selection as a single FK here (rather
 * than an `is_selected` flag on every offer) means "pick supplier X" is one UPDATE
 * of one column — exactly-one-selected is structural, no flip-two-rows race.
 *
 * `selected_offer_id` and bom_quote_offers.quote_line_id form a circular FK pair —
 * set null on delete so removing an offer never blocks the line.
 */
export const bomQuoteLines = pgTable(
  'bom_quote_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Which BOM line is being quoted.
    bomLineItemId: uuid('bom_line_item_id')
      .notNull()
      .references(() => bomLineItems.id, { onDelete: 'cascade' }),

    // Denormalized for tenant-scoped reads without joining up through the line.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // The forwarded submission the customer ACCEPTED for this line — the same role
    // `fab_quotes.accepted_org_selection_id` plays for a whole fab project, one level down
    // because component sourcing settles per line rather than per project.
    //
    // It names a bom_quote_org_selections row, not an offer, and that is the point: a
    // customer can only accept something a vendor actually forwarded, and the FK is what
    // guarantees it rather than a service check that can be forgotten. Circular FK (line ->
    // selection -> offer -> line), so the reference type is annotated to break the cycle.
    // Set null so withdrawing a forward clears the acceptance instead of blocking it.
    acceptedOrgSelectionId: uuid('accepted_org_selection_id').references(
      (): AnyPgColumn => bomQuoteOrgSelections.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One current snapshot per BOM line — re-freeze replaces it. Also closes the
    // concurrent double-freeze race (a second insert fails instead of duplicating).
    // The unique constraint provides the index, so no separate one on this column.
    unique('uq_bom_quote_lines_line').on(t.bomLineItemId),
    index('idx_bom_quote_lines_org').on(t.orgId),
  ],
);

/**
 * bom_quote_offers — one frozen candidate offer on a quoted BOM line.
 *
 * This is an IMMUTABLE snapshot: the exact price/stock/lead a source showed at
 * quote time, copied in (not referenced). supplier_offers is a 5-day cache that
 * gets overwritten, so the quote can't read from it — it must carry its own values,
 * which is what lets an old project keep its original pricing forever.
 *
 * One row per provider we ATTEMPTED — including providers that were out of stock,
 * didn't carry the part, or errored (price null, `reason` set). That's what lets the
 * admin grid render every provider's cell and reproduce it for old projects. The
 * parent bom_quote_lines row points at the winner via selected_offer_id — selection
 * is NOT stored here.
 *
 * `quote_line_id` and bom_quote_lines.selected_offer_id form a circular FK pair;
 * the reference return type is annotated AnyPgColumn to break the type cycle.
 */
export const bomQuoteOffers = pgTable(
  'bom_quote_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The quote line this offer is a candidate for. Circular FK — cascade so a
    // line's offers are removed with it.
    quoteLineId: uuid('quote_line_id')
      .notNull()
      .references((): AnyPgColumn => bomQuoteLines.id, { onDelete: 'cascade' }),

    // Denormalized for tenant-scoped reads.
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    // NULLABLE: an errored / not-found provider has no resolved component.
    componentId: uuid('component_id').references(() => components.id, {
      onDelete: 'set null',
    }),
    // Where the offer came from — the offer_source enum (digikey | mouser | vendor).
    source: offerSource('source').notNull(),

    // WHOSE offer this is. Distinct from `source`: a DigiKey price is sourced from DigiKey but
    // belongs to elecbits, which quotes it to the customer like any other vendor. Every offer
    // has an owning org; that is what lets the comparison grid put one column per vendor and
    // what an order line records so a payout can be computed from frozen rows.
    quotedByOrgId: uuid('quoted_by_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The person who entered it, for a vendor-authored price. NULL for an API-sourced offer —
    // nobody authored those — which is also how they are found (see the partial indexes below).
    // Set null on delete so a departed member's quote is orphaned, not removed.
    quotedByMembershipId: uuid('quoted_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    // Provenance back to the live row it was snapshotted from (a supplier_offers or
    // vendor_quote id). Nullable — that row may be gone/refreshed later; the frozen
    // values below are the source of truth regardless.
    sourceRefId: uuid('source_ref_id'),

    // Frozen pricing. `quantity` is the REAL order qty — the BOM line's per-board
    // quantity times the project's board count (bom_line_items.quantity stays per-board).
    // `adjusted_qty` is the qty this offer was actually priced at — the same, unless the
    // order was below the chosen variation's MOQ and got bumped up (flag qty_bumped_to_moq).
    quantity: integer('quantity').notNull(),
    adjustedQty: integer('adjusted_qty'),
    currency: text('currency'),
    unitPrice: numeric('unit_price'), // per-unit at the applicable break for adjusted_qty
    priceBreaks: jsonb('price_breaks'), // the chosen variation's full tier table, frozen

    /*
     * ── MCMA: what turns a SOURCED price into a QUOTED one ────────────────────────────
     *
     * `unit_price` above is what Elecbits PAYS — the distributor's price at the applicable
     * break. Every column below exists because, until now, that was also what the customer was
     * shown and what checkout charged: no margin, no duty, no tax, and `source: 'digikey'`
     * published beside it. The buy price, labelled with the supplier.
     *
     * Component sourcing takes the FULL model (note 62 §2): one line is one MPN, so it has an
     * HSN code, a country of origin and a single source currency, and every input below has a
     * well-defined value.
     *
     *     unit_price
     *       + freight + insurance   → the assessable (CIF) value
     *       + BCD                   → basic_customs_duty_pct OF the assessable value
     *       + SWS                   → sws_percent, POINTS of the assessable value
     *       + inland
     *       = landed_unit_price
     *       + margin (margin_bps)   = quoted_unit_price
     *
     * ONE CURRENCY throughout — the offer's own. A DigiKey line is USD and a vendor's is INR;
     * the uplifts are applied in whichever it is, so nothing here mixes monies. Converting is a
     * separate decision taken at ORDER time, at the checkout boundary that already does it.
     *
     * The duty rates and IGST are defaulted per line from `hsn_import_rules`, keyed on the
     * component's classified `hsn_code`. Freight, insurance and inland default to ZERO: they are
     * per-consignment logistics, not tariff facts, and must not move a price until someone
     * applies them deliberately.
     *
     * SIX decimal places on the money below, not the two or four the rest of the system uses.
     * `unit_price` is an unconstrained numeric holding whatever the distributor published, and
     * DigiKey and Mouser quote high-volume passives at five: 0.00868, 0.10666. Rounding those to
     * 4dp moves a price that has already been quoted, and multiplied by a 40,000-board run the
     * difference is real money. 6dp holds every observed price with headroom; the rounding to
     * paise happens once, at checkout, where the line total is formed.
     */

    // Per unit, in the offer's own currency. The CIF block.
    freight: numeric('freight', { precision: 14, scale: 6 }).notNull().default('0'),
    insurance: numeric('insurance', { precision: 14, scale: 6 }).notNull().default('0'),

    // Basic customs duty, as a rate ON the assessable value. From the tariff line.
    basicCustomsDutyPct: numeric('basic_customs_duty_pct', { precision: 6, scale: 2 })
      .notNull()
      .default('0'),
    /*
     * The social welfare surcharge, as percentage POINTS OF ASSESSABLE VALUE — 0.75 against a
     * 7.5% BCD — which is how `hsn_import_rules` carries it and the only form that can express
     * the whole tariff. It is USUALLY 10% of the duty, and treating it as exactly that would be
     * wrong on 49 of the 1,934 lines and undefined on the 3 that levy it against a zero BCD.
     *
     * NOTE the divergence from fabrication, which takes its SWS as a rate ON THE DUTY. Fab has
     * no classifier and no HSN link, so its rate is typed by a human where "10% of the duty" is
     * the natural way to say it; here the number is read from the tariff and must mean what the
     * tariff means. Deliberate, and recorded so the two are not "fixed" into agreement by
     * someone who sees only one of them.
     */
    swsPercent: numeric('sws_percent', { precision: 6, scale: 2 }).notNull().default('0'),
    // Inland freight and handling this side of the border, per unit.
    inland: numeric('inland', { precision: 14, scale: 6 }).notNull().default('0'),

    // Markup on the LANDED cost, in bps (1500 = 15%). Defaults to the platform's 15%.
    marginBps: integer('margin_bps').notNull().default(1500),

    // IGST on the import, from the tariff line. Carried on the offer rather than derived at
    // checkout so the rate that was QUOTED is the rate that is BILLED, even if the tariff moves.
    igstPercent: numeric('igst_percent', { precision: 6, scale: 2 })
      .notNull()
      .default('0'),

    // Derived on write from everything above, never accepted from a client. Null only on an
    // offer that carries no price at all (a not-found or out-of-stock row).
    landedUnitPrice: numeric('landed_unit_price', { precision: 14, scale: 6 }),
    // What the customer is shown and charged. The ONLY unit figure that crosses the boundary.
    quotedUnitPrice: numeric('quoted_unit_price', { precision: 14, scale: 6 }),

    // Frozen availability of the chosen variation, so the comparison reproduces later.
    stock: integer('stock'),
    moq: integer('moq'),
    // Which packaging variation this offer is for (Cut Tape / Tape & Reel / Tray…) —
    // identifies the chosen variation among a part's several, so the frozen price/MOQ
    // is traceable to a specific orderable form.
    packaging: text('packaging'),
    leadTimeDays: integer('lead_time_days'),

    // Per-provider outcome. NULL = priced (a real offer with a unit_price). Otherwise
    // a controlled reason code the UI renders and the retry logic keys on:
    //   out_of_stock | not_found | no_price               -> terminal (don't retry)
    //   auth_error | token_error | server_error | timeout -> transient (retry)
    // Failures are frozen HERE only — never cached in supplier_offers.
    reason: offerReason('reason'),
    // Caveats on an otherwise-priced offer — qty_bumped_to_moq / insufficient_stock. An
    // array (both can apply); empty = a clean priced offer. A DIFFERENT axis from
    // `reason`: a flagged offer is still a real, buyable price.
    flags: offerFlag('flags').array().notNull().default([]),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_bom_quote_offers_line').on(t.quoteLineId),
    // Cheapest-first within a line (the auto-select / comparison query).
    index('idx_bom_quote_offers_line_price').on(t.quoteLineId, t.unitPrice),
    index('idx_bom_quote_offers_component').on(t.componentId),
    index('idx_bom_quote_offers_org').on(t.orgId),
    // The comparison grid reads a line's offers grouped by the org that quoted them.
    index('idx_bom_quote_offers_quoted_by').on(t.quoteLineId, t.quotedByOrgId),
    // Two uniqueness rules, split on whether a person authored the offer, because the two
    // kinds key on different things:
    //   vendor-authored — one price per person per line, add-once then modify (fab's rule);
    //   API-sourced     — one row per provider per line, refreshed in place by enrichment.
    uniqueIndex('uq_bom_quote_offers_member')
      .on(t.quoteLineId, t.quotedByMembershipId)
      .where(sql`${t.quotedByMembershipId} IS NOT NULL`),
    uniqueIndex('uq_bom_quote_offers_api_source')
      .on(t.quoteLineId, t.quotedByOrgId, t.source)
      .where(sql`${t.quotedByMembershipId} IS NULL`),
  ],
);

/**
 * bom_quote_org_selections — tier 2. The offer one org FORWARDS to the customer for one BOM
 * line. Sits between "a vendor priced this line" and "the customer accepted it": an offer that
 * has not been forwarded is the vendor's own working note and must never reach the customer.
 *
 * Keyed per (line, org) rather than per (project, org) as fab is, because component sourcing
 * settles line by line — a vendor forwards 60 of a project's 100 lines and stays silent on the
 * rest, and the customer takes line 7 from one supplier and line 8 from another.
 *
 * This is the row the comparison grid renders as one cell, and the row
 * `bom_quote_lines.accepted_org_selection_id` points at when the customer accepts.
 */
export const bomQuoteOrgSelections = pgTable(
  'bom_quote_org_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The line being forwarded, and the project + customer it belongs to (denormalized so the
    // composite FK below can pin the tenant).
    bomLineItemId: uuid('bom_line_item_id')
      .notNull()
      .references(() => bomLineItems.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (project owner)

    // The org doing the forwarding, and the member who did it.
    quotedByOrgId: uuid('quoted_by_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    selectedByMembershipId: uuid('selected_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // The offer this org is putting forward. Nullable so un-forwarding clears the pick and
    // keeps the row — the history of who forwarded, and when, survives a withdrawal.
    selectedOfferId: uuid('selected_offer_id').references(
      (): AnyPgColumn => bomQuoteOffers.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable, and can only attach to a project the customer owns — the same
    // composite-FK trick the quote and PO/PI tables use.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'bom_quote_org_selections_project_fk',
    }).onDelete('cascade'),
    // One forwarded offer per org per line. A re-forward replaces the pick rather than
    // adding a second row, so "what is this vendor offering on this line" has one answer.
    unique('uq_bom_quote_org_selection').on(t.bomLineItemId, t.quotedByOrgId),
    // The grid: every org's forward for a line.
    index('idx_bom_quote_org_selections_line').on(t.bomLineItemId),
    // The vendor's own view, and the per-vendor roll-up the customer sees before checkout.
    index('idx_bom_quote_org_selections_project_org').on(t.projectId, t.quotedByOrgId),
  ],
);
