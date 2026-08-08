import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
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
import { DEFAULT_ENRICHMENT_STATUS } from '../../shared/constants/constants.js';
import { bomFiles } from './bom.js';
import { components } from './components.js';
import { enrichmentStatus, offerFlag, offerReason, offerSource } from './enums.js';
import { organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * The quoting flow: a parsed BOM line -> the quote line that records its choice ->
 * the frozen candidate offers it chose from. bom_quote_lines and bom_quote_offers
 * form a circular FK pair (line points at the winning offer; offer points back at
 * its line), so they live together here.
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

    // The chosen offer. Circular FK -> bom_quote_offers.id; set null so deleting an
    // offer clears the pick rather than blocking it.
    selectedOfferId: uuid('selected_offer_id').references(
      (): AnyPgColumn => bomQuoteOffers.id,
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
    // Where the offer came from — the offer_source enum (digikey | mouser | ...).
    // Add 'vendor' to the enum when vendor quoting lands.
    source: offerSource('source').notNull(),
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
  ],
);
