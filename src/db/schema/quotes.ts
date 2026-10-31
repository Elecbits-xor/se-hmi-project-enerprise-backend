import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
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
import { materialCategories } from './material-categories.js';
import { projects } from './projects.js';
import { globalUoms, type QuoteUomSnapshot } from './uom.js';
import { globalPackagings, type QuotePackagingSnapshot } from './packaging.js';
import type { QuoteMslSnapshot } from './msl.js';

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
    /**
     * The line this one was copied from, when this project is a copy of another (note 38).
     *
     * A copy's lines are fresh rows with fresh ids, so without this there is no way to carry a
     * price back to the line it was quoted for. Matching on MPN and position would hold only
     * until the copy is edited — which is the entire purpose of the copy.
     *
     * NULL for any line that is not a copy, which is almost all of them.
     */
    originLineId: uuid('origin_line_id').references((): AnyPgColumn => bomLineItems.id, {
      onDelete: 'set null',
    }),
    /*
     * The manufacturer part number as typed on the BOM, kept whether or not it matched a
     * catalogue entry.
     *
     * NULLABLE since materials sourcing: "Isopropyl alcohol 99%, 5 L" has no part number and is
     * still perfectly quotable by a human. An ELECTRICAL line must have one — that is what the
     * distributor APIs look up — which is enforced on the way in, not here, because the rule
     * depends on the project's `bom_type`. Null, never '': an empty string would compare equal
     * to another empty string and start merging unrelated rows again.
     */
    rawMpn: text('raw_mpn'),
    /*
     * WHAT the item is, generically: "Resistor", "COUPLING", "Instant adhesive". A different fact
     * from `raw_mpn` (WHICH exact one) and from `description_hint` (to what SPEC) — a real
     * mechanical BOM carries all three, and folding the name into the description makes both
     * unsearchable, so "every coupling on this project" stops being answerable.
     *
     * Nullable: an electronic line is identified by its MPN and the name can be filled from the
     * resolved catalogue entry. For a mechanical or other-material line it is the customer's only
     * label, and the service requires it there.
     */
    itemName: text('item_name'),
    /*
     * The unit the customer is ASKING in, and the form they want it supplied in.
     *
     * `bom_quote_offers` already carries a `uom` for the answer; until now there was nowhere to
     * state the question, so a line reading `quantity: 100` of wire could be quoted per metre or
     * per reel and nobody could tell the two apart. That is a wrong-quantity-delivered bug for
     * anything not counted in pieces — glue, tape, wire, sheet.
     *
     * REFERENCES, not the jsonb snapshot the offer stores. An offer freezes its unit because a
     * quote is a commitment that must read the same forever; a line is a request, editable until
     * the project is shared, so a live catalogue id is the honest shape — and it can be validated
     * against `status = 'active'`, which a snapshot cannot.
     *
     * Plain FKs with `restrict`, as six other tables do (see `inventory.ts`): both catalogues are
     * platform-wide and have no `org_id`, so there is no composite key to match, and a unit that
     * something is quoted in must not be deletable underneath it.
     *
     * Packaging is a PREFERENCE here ("on reel, for pick-and-place"), not a specification: what is
     * actually supplied is whatever the accepted offer's own `packaging` says.
     */
    uomId: uuid('uom_id').references(() => globalUoms.id, { onDelete: 'restrict' }),
    packagingId: uuid('packaging_id').references(() => globalPackagings.id, {
      onDelete: 'restrict',
    }),
    manufacturerHint: text('manufacturer_hint'), // optional maker from the BOM, disambiguates same-MPN parts
    descriptionHint: text('description_hint'), // the BOM's own description — helps match, and shown on no_source lines
    designatorHint: text('designator_hint'), // the BOM's reference designators (e.g. "R1, R2"), merged across duplicate MPNs
    quantity: integer('quantity').notNull(), // required for this line — from the BOM; lines without a qty aren't enqueued

    /*
     * ── What the buyer requires of the PART, stated on the BOM ───────────────────────
     *
     * Three conditions a buyer puts on a part before anyone quotes it, captured in the same
     * mapping step as `manufacturer_hint` and `description_hint` above — from their own
     * spreadsheet, before any quoting happens.
     *
     * On the LINE rather than on the agreement because they are facts about a part, not about
     * an order: a moisture-sensitive IC can want a tighter date code than the passives beside
     * it, a solder paste has a shelf life and a resistor does not, and a CoC is demanded for
     * the parts that matter rather than uniformly.
     *
     * Component sourcing only, by construction — it is the one service with a BOM, so the
     * other three have no row to carry them and no part for them to describe.
     *
     * NUMBERS, not free text. Receiving already captures what each would be checked against
     * (`grn_lines.date_code`, `shelf_life_duration` / `_unit`, `manufacturing_date`,
     * `expiry_date`), so a stated integer can become a real gate at the goods-in bench later.
     * "≤ 24 Months" as a string is a dead end.
     */

    /** The oldest date code the buyer will accept, in months. Null = they did not say. */
    dateCodeMaxAgeMonths: integer('date_code_max_age_months'),

    /**
     * How much of the part's own shelf life must be left on arrival, as a percentage.
     *
     * Of THAT item's shelf life, not of a fixed window — which is why it is a percentage and
     * not a duration. Meaningless on a part that does not expire, and
     * `grn_lines.shelf_life_applicable` is what decides that, per item, at receipt.
     */
    minShelfLifeRemainingPct: integer('min_shelf_life_remaining_pct'),

    /**
     * Whether a certificate of conformance must accompany the goods.
     *
     * `not null` with a default, unlike the two above: "not required" is the ordinary state
     * and a tri-state would make every reader handle a null that means the same thing as
     * false. The two integers are genuinely tri-state — a null there means the buyer stated
     * no limit, which is not the same as a limit of zero.
     */
    cocRequired: boolean('coc_required').notNull().default(false),
    /*
     * Our category for the line's part, chosen by hand on the sourcing screen where the automatic
     * filing (the distributor category mapping, then the catalogue's own words) left it under
     * Other. NULL means automatic.
     *
     * On the LINE, so it belongs to this project: another project with the same part decides for
     * itself, and the shared catalogue is never touched. When the part arrives at IQC against this
     * project, it is filed under this category. Keys are named below: the generated names would
     * pass Postgres's 63-character limit.
     */
    materialCategoryId: uuid('material_category_id'),
    // Who chose it. There is no general audit log, so the line carries its own answer.
    materialCategorySetByMembershipId: uuid('material_category_set_by_membership_id'),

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
    // Restrict: a category in use is retired (status), never deleted, so a choice keeps resolving.
    foreignKey({
      columns: [t.materialCategoryId],
      foreignColumns: [materialCategories.id],
      name: 'bom_line_items_material_category_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.materialCategorySetByMembershipId],
      foreignColumns: [memberships.id],
      name: 'bom_line_items_category_set_by_fk',
    }).onDelete('set null'),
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
    /**
     * The offer this one was mirrored FROM, on the copy of this project (note 40).
     *
     * Distinct from `source_ref_id` above, which points at `supplier_offers` — the API cache
     * snapshot. The two are never both set: one says "this is the API response I froze", the
     * other says "this is the quote I copied and marked up". Merging them would need a
     * discriminator for which table a value points at, and the only candidate — infer it from
     * `quoted_by_org_id` — ties how you read the pointer to org identity.
     *
     * What makes a re-copy possible: it is how an offer on the original finds the offer on the
     * copy it came from, so a refresh updates in place instead of stacking duplicates — and a
     * live forward pointing at this offer keeps working.
     */
    sourceQuoteOfferId: uuid('source_quote_offer_id').references(
      (): AnyPgColumn => bomQuoteOffers.id,
      { onDelete: 'set null' },
    ),

    // Frozen pricing. `quantity` is the qty this offer is quoted for — the BOM line's per-board
    // quantity times the project's board count (bom_line_items.quantity stays per-board), or more
    // where a vendor stated a larger one (a full reel); never less.
    // `adjusted_qty` is the qty this offer was actually priced at — the same, unless the
    // order was below the chosen variation's MOQ and got bumped up (flag qty_bumped_to_moq).
    quantity: integer('quantity').notNull(),
    adjustedQty: integer('adjusted_qty'),
    currency: text('currency'),
    /*
     * What the SELLER pays, per unit, at the applicable break for `adjusted_qty`.
     *
     * Named `sourced_unit_cost` to match the cost lines fabrication, assembly and box build
     * already store (`FabCostLine.sourcedUnitCost`). It was `unit_price`, which said nothing
     * about which side of the boundary it sat on — and the whole disclosure bug this table had
     * was that a *cost* named like a *price* got published as one.
     */
    sourcedUnitCost: numeric('sourced_unit_cost'),
    priceBreaks: jsonb('price_breaks'), // the chosen variation's full tier table, frozen

    /*
     * ── MCMA: what turns a SOURCED cost into a QUOTED price ───────────────────────────
     *
     * `sourced_unit_cost` above is what the SELLER pays — the distributor's price at the
     * applicable break for an API offer, or the vendor's own cost for one they entered. Every
     * column below exists because, until now, that was also what the customer was shown and what
     * checkout charged: no margin, no duty, no tax, and `source: 'digikey'` published beside it.
     * The buy price, labelled with the supplier.
     *
     * Component sourcing takes the FULL model (note 62 §2): one line is one MPN, so it has an
     * HSN code, a country of origin and a single source currency, and every input below has a
     * well-defined value.
     *
     *     sourced_unit_cost
     *       + freight + insurance   → the assessable (CIF) value
     *       + BCD                   → basic_customs_duty_pct OF the assessable value
     *       + SWS                   → sws_percent, POINTS of the assessable value
     *       + inland
     *       = landed_unit_cost
     *       + margin (margin_bps)   = quoted_unit_price
     *
     * WHO FILLS THESE IN depends on who is quoting, and that is the point:
     *
     *   - a VENDOR entering their own price states their own uplifts, exactly as they do on a
     *     fabrication, assembly or box build cost line. They are the seller; the margin is
     *     theirs.
     *   - an API offer (digikey / mouser) has no one to type them, so it takes the platform
     *     defaults: duty and IGST from `hsn_import_rules` keyed on the part's classified code,
     *     margin 15%, logistics zero. Those defaults exist FOR the automatic path — they are not
     *     a substitute for a vendor's own figures.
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
     * `sourced_unit_cost` is an unconstrained numeric holding whatever the distributor published,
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
     * COMPONENT SOURCING IS THE ONLY SERVICE THAT CARRIES THIS. Fabrication briefly had a
     * surcharge field and no longer does: it collects anti-dumping duty instead, because a bare
     * board attracts that and its BCD/SWS were left at zero on every real quote. The difference
     * is the classifier — component sourcing resolves every part to an HSN code and reads both
     * rates from `hsn_import_rules`, so they cost nothing to populate and are right per part,
     * while fabrication has no classifier and every rate there is typed by a human.
     */
    swsPercent: numeric('sws_percent', { precision: 6, scale: 2 }).notNull().default('0'),
    // Inland freight and handling this side of the border, per unit.
    inland: numeric('inland', { precision: 14, scale: 6 }).notNull().default('0'),

    // Markup on the LANDED cost, in bps (1500 = 15%). Defaults to the platform's 15%.
    marginBps: integer('margin_bps').notNull().default(1500),

    /*
     * TWO TAXES, and they are not the same one. Keeping them in separate columns is the whole
     * point: they have different bases, different payers and different consequences.
     *
     *   igst_percent — IGST paid at CUSTOMS, on (assessable + duty). We pay it and reclaim it as
     *                  input tax credit, so it is NOT a cost, NOT part of `landed_unit_cost`, and
     *                  NEVER billed. Carried for duty planning and cash flow.
     *
     *   tax_rate_bps — output GST on the SALE, charged on `quoted_unit_price`. This is the one
     *                  the customer pays and the only one that reaches an invoice. Named and
     *                  denominated exactly as box build, assembly and fabrication name it,
     *                  because it is the same tax — they apply it to an offer subtotal and this
     *                  applies it per line, but a difference of LEVEL is visible from where the
     *                  field sits and does not need the name to carry it.
     *
     * They usually carry the same number, which is exactly why one column used to do both jobs —
     * and why the amount happened to come out right while the model was wrong. The moment they
     * diverge (a concessional import rate under notification, a part whose domestic rate differs)
     * a single column bills the wrong one with nothing to flag it.
     *
     * Both default from the part's tariff line and are frozen here rather than derived at
     * checkout, so the rate that was QUOTED is the rate that is BILLED even if the tariff moves.
     */
    igstPercent: numeric('igst_percent', { precision: 6, scale: 2 })
      .notNull()
      .default('0'),
    taxRateBps: integer('tax_rate_bps').notNull().default(0),

    // Derived on write from everything above, never accepted from a client. Null only on an
    // offer that carries no price at all (a not-found or out-of-stock row).
    landedUnitCost: numeric('landed_unit_cost', { precision: 14, scale: 6 }),
    // What the customer is shown and charged. The ONLY unit figure that crosses the boundary.
    quotedUnitPrice: numeric('quoted_unit_price', { precision: 14, scale: 6 }),

    /*
     * ── What is being supplied, in the same vocabulary the other three services use ──────
     *
     * These exist so a component-sourcing line describes its supply the way a box build,
     * assembly or fabrication line does — same catalogues, same snapshots, one editor.
     *
     * Snapshots rather than ids: a catalogue entry can be renamed or retired, and a quote has
     * to keep reading as it was quoted. Same reasoning as `QuoteUomSnapshot` everywhere else.
     */

    /**
     * The unit this line is priced in, frozen from the global catalogue.
     *
     * Usually the plain count unit — a BOM line is usually pieces. Not always, which is why it
     * is a real field and not an assumption: a BOM carries wire, sleeving and solder, measured
     * in metres or grams.
     */
    uom: jsonb('uom').$type<QuoteUomSnapshot>(),

    /**
     * The catalogue packaging the part is supplied in, frozen. NULL when nothing in the
     * catalogue matches — see `supplierPackaging`.
     */
    packaging: jsonb('packaging').$type<QuotePackagingSnapshot>(),

    /**
     * What the PROVIDER called the packaging, verbatim — "Cut Tape (CT)", "Digi-Reel®",
     * "Tape & Reel (TR)".
     *
     * Kept beside the snapshot rather than replaced by it, because they are different facts.
     * The snapshot says which catalogue form this is; this says which orderable variation the
     * price and MOQ were frozen against, in the supplier's own words. A distributor's variation
     * names do not all exist in a catalogue — "Digi-Reel®" is a DigiKey reeling service, "Each"
     * is not a packaging at all — so resolving is best-effort and the original never gets lost.
     */
    supplierPackaging: text('supplier_packaging'),

    /**
     * The moisture sensitivity level the SELLER states for what they are supplying, frozen from
     * `global_msl_levels`. NULL means not stated — which is not the same answer as the
     * 'Not Applicable' level, and the two must not be conflated.
     *
     * On the offer rather than read off the component because it is the seller's claim about
     * THEIR stock: an alternate part, or a reel stored dry, can differ from the catalogue's
     * classification, and IQC needs what was promised, not what was assumed.
     */
    msl: jsonb('msl').$type<QuoteMslSnapshot>(),

    /** HSN (goods) or SAC (services) for THIS line. Defaults from the part's classified
     *  `hsn_code`; a vendor may state their own, which matters while the classifier is
     *  returning `default_error` for most parts. */
    taxCode: text('tax_code'),

    /** Free text about what is actually being supplied — what a vendor writes when quoting an
     *  ALTERNATE part rather than the exact MPN. Defaults from the catalogue for an API offer. */
    description: text('description'),

    // Frozen availability of the chosen variation, so the comparison reproduces later.
    stock: integer('stock'),
    moq: integer('moq'),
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
    // Cheapest-first within a line. Note the auto-forward no longer uses it: `pickBestOffer`
    // ranks in memory over the rows the freeze just wrote, and it ranks on the QUOTED price
    // now, not the cost indexed here. Kept for ad-hoc cost analysis, which is the only thing
    // that still sorts a line's offers by what we pay.
    index('idx_bom_quote_offers_line_price').on(t.quoteLineId, t.sourcedUnitCost),
    index('idx_bom_quote_offers_component').on(t.componentId),
    index('idx_bom_quote_offers_org').on(t.orgId),
    // The comparison grid reads a line's offers grouped by the org that quoted them.
    index('idx_bom_quote_offers_quoted_by').on(t.quoteLineId, t.quotedByOrgId),
    // Three uniqueness rules, because three kinds of offer key on three different things:
    //   vendor-authored — one price per person per line, add-once then modify (fab's rule);
    //   API-sourced     — one row per provider per line, refreshed in place by enrichment;
    //   mirrored        — one row per offer ON THE COPY, whatever its source.
    uniqueIndex('uq_bom_quote_offers_member')
      .on(t.quoteLineId, t.quotedByMembershipId)
      .where(sql`${t.quotedByMembershipId} IS NOT NULL`),
    /*
     * Mirrors are excluded deliberately. A mirror carries the copy's offer `source` across
     * unchanged, so two offline vendors quoting the same line on elecbits' copy both arrive as
     * 'vendor' — and keying on `(line, org, source)` rejected the second one. The mirror
     * swallows that error, so the price simply never reached the customer: silently, with no
     * UI signal. The copy exists precisely so elecbits can gather several suppliers' prices,
     * which made this reachable in normal use rather than a corner case.
     */
    uniqueIndex('uq_bom_quote_offers_api_source')
      .on(t.quoteLineId, t.quotedByOrgId, t.source)
      .where(sql`${t.quotedByMembershipId} IS NULL AND ${t.sourceQuoteOfferId} IS NULL`),
    /*
     * What keeps mirrors unique instead: one mirror per offer on the copy. This is the rule the
     * mirror writer already enforces in code by looking rows up on `source_quote_offer_id`
     * before deciding to update or insert; stating it here makes a concurrent second pass fail
     * loudly rather than duplicate the row. Sibling of fab's `uq_fab_quote_offer_source_offer`.
     * No WHERE clause needed — Postgres allows many NULLs in a unique index, so every
     * non-mirrored offer is unaffected.
     */
    uniqueIndex('uq_bom_quote_offer_source_offer').on(t.sourceQuoteOfferId),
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
