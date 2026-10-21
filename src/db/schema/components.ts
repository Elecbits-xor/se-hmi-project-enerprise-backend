import {
  char,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { distributorCategories } from './distributor-categories.js';
import { hsnCodeReason, offerSource } from './enums.js';
import { globalMslLevels } from './msl.js';

/**
 * The global part catalog and its supplier price cache. Both are GLOBAL (no
 * org_id): a part and its distributor prices are the same fact for every tenant,
 * which is what keeps two BOMs that share an MPN from overwriting each other.
 */

/**
 * components — the global MPN catalog. ONE row per real, source-confirmed part,
 * shared across every tenant (no org_id).
 * This table holds only what is intrinsic to the part itself — its identity,
 * description, classification, compliance status and technical parameters. It is
 * deliberately free of anything that varies by who is buying or when:
 */
export const components = pgTable(
  'components',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // Identity. mpn_key is the normalized dedupe key — normalize(mpn) (trim +
    // lowercase) — and is the UNIQUE constraint, NOT mpn alone: it's what lookups
    // and upserts match on, so two BOMs spelling the same part differently converge
    // to one row. `mpn`/`manufacturer` are kept raw for display.
    mpnKey: text('mpn_key').notNull().unique(),
    mpn: text('mpn').notNull(),
    manufacturer: text('manufacturer').notNull(),

    // Which provider's data filled this descriptive row (DigiKey -> Mouser -> ...
    // fallback). Records ownership so re-enrichment knows whom to refresh from and
    // whose values are shown when providers disagree. Shares the offer_source enum
    // with supplier_offers.source — one controlled set of distributors.
    primarySource: offerSource('primary_source'),

    // Description + classification (as returned by the enriching distributor).
    description: text('description'), // short line, e.g. "MOSFET P-CH 20V 3.7A SOT23"
    detailedDescription: text('detailed_description'), // long-form spec string
    category: text('category'),
    /*
     * The exact distributor category the part came from, resolved at lookup. `category` keeps the
     * raw text; this is what the material category is worked out from, because a name alone is
     * ambiguous ("Accessories" exists under a dozen DigiKey parents).
     */
    distributorCategoryId: uuid('distributor_category_id').references(
      () => distributorCategories.id,
      { onDelete: 'set null' },
    ),
    lifecycleStatus: text('lifecycle_status'), // Active | Obsolete | NRND | ... (distributor strings vary; text, not enum)

    // Reference links / media (intrinsic to the part).
    datasheetUrl: text('datasheet_url'),
    imageUrl: text('image_url'),
    productUrl: text('product_url'), // canonical distributor product page

    // Compliance / trade classification — part-intrinsic, not tenant-specific.
    rohsStatus: text('rohs_status'),
    reachStatus: text('reach_status'),
    /**
     * Moisture sensitivity, kept as a PAIR: what the supplier said, and what we resolved it to.
     *
     * `mslRaw` is the supplier's own string, verbatim — `5A  (24 Hours)`, `Not Applicable`. It is
     * never displayed and nothing reads it to decide anything; it is there so a normaliser that
     * gets a wording wrong can be re-run over what we already hold instead of refetching every
     * part from the API. (The same string is inside `supplier_offers.raw`; this is the copy that
     * saves every reader a dig through jsonb.)
     *
     * `mslLevelId` is the answer: a row in `global_msl_levels`, carrying the floor life that IQC
     * will read to decide whether a reel needs baking. Null means UNKNOWN — a supplier who sent
     * nothing, or a string the normaliser did not recognise. A part that genuinely has no moisture
     * sensitivity resolves to the 'Not Applicable' level instead, because those two answers must
     * not look alike to whoever is holding the bag.
     */
    mslRaw: text('msl_raw'),
    mslLevelId: uuid('msl_level_id').references(() => globalMslLevels.id, {
      onDelete: 'restrict',
    }),
    eccn: text('eccn'), // US export control number, e.g. "EAR99"
    htsusCode: text('htsus_code'), // US HTS classification, e.g. "8541.29.0055"
    // Indian HSN tariff code, resolved by the classifier from the description at
    // enrichment time. A soft reference to hsn_import_rules.hsn_code (join for duty
    // rates) — deliberately NOT a hard FK: the classifier's fallback code may not be
    // a seeded row, and a FK violation must never break storing the component.
    hsnCode: char('hsn_code', { length: 8 }),
    // How hsn_code was determined (matched | default_no_match | default_error). Lets
    // re-enrichment tell a genuine verdict (keep) from a transient failure-default
    // (re-classify) without ever storing a null code. See HSN_CODE_REASONS.
    hsnCodeReason: hsnCodeReason('hsn_code_reason'),

    // last_enriched_at is the freshness anchor for the catalog row itself;
    lastEnrichedAt: timestamp('last_enriched_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_components_mpn').on(t.mpn),
    index('idx_components_manufacturer').on(t.manufacturer),
    // Join to hsn_import_rules for duty rates, and filter by tariff code.
    index('idx_components_hsn').on(t.hsnCode),
  ],
);

/**
 * supplier_offers — the per-provider price/stock cache for a part.
 *
 * ONE row per (component, source): the latest data we pulled from a distributor
 * API (DigiKey, Mouser, Arrow, LCSC, ...). It is the live TTL cache checked FIRST
 * before any API call — `expires_at > now()` is a hit, else we refetch and
 * overwrite the row.
 *
 * Design for many providers, whose payloads differ wildly:
 *   - the shared core is normalized into COLUMNS (price, stock, moq, lead time in
 *     DAYS, packaging) — comparable across providers regardless of their format;
 *   - each provider's untouched payload is kept in `raw` so nothing is lost and a
 *     provider-specific field never forces a schema change;
 *   - `source` is TEXT, not a pg enum, so adding Arrow/LCSC later is a data change
 *     (a new value + a mapper), not a migration.
 *
 * Normalization the mapper must do: parse string prices (Mouser "₹655.06") to
 * numeric, and convert lead time to DAYS (DigiKey reports weeks).
 */
export const supplierOffers = pgTable(
  'supplier_offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    componentId: uuid('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),

    // Which distributor this offer came from — the offer_source enum (digikey |
    // mouser | ...); a new provider is a migrated addition, not any loose string.
    source: offerSource('source').notNull(),

    // Currency is per-row (all variations of a part share it). Lead time is
    // product-level (not per packaging), so it lives here too, ALWAYS in days.
    currency: text('currency'), // ISO 4217, e.g. "INR"
    leadTimeDays: integer('lead_time_days'), // weeks/other units converted to days
    // Product-level total available (not per packaging) — DigiKey QuantityAvailable /
    // Mouser AvailabilityInStock. Cached so the cache path can tell an out-of-stock part
    // (explicit 0) from an unpriceable one when no variation carries an orderable price.
    stock: integer('stock'),

    // Every packaging variation, normalized: [{ supplierPartNumber?, packaging?,
    // moq?, stock?, priceBreaks:[{ qty, unitPrice, totalPrice? }] }]. The cache is
    // quantity-agnostic — the per-line selector picks the fitting variation at the
    // line's quantity — so we store them ALL, not one pre-selected offer.
    variations: jsonb('variations'),

    // The full, untouched provider payload — provenance + home for anything not
    // promoted to a column above.
    raw: jsonb('raw'),

    // Cache control: fetched_at is when we called the API; expires_at is the TTL
    // gate (hit while expires_at > now()). Both drive the refetch-vs-reuse decision
    // and the crash-safety sweep.
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One current cached offer per part per provider — the upsert target on refresh.
    unique('uq_supplier_offers_component_source').on(t.componentId, t.source),
    index('idx_supplier_offers_component').on(t.componentId),
    index('idx_supplier_offers_expires').on(t.expiresAt), // TTL sweeps / refresh scans
  ],
);
