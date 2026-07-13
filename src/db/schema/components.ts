import {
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

    // Identity. mpn_key is the normalized dedupe key — normalize(manufacturer) +
    // ':' + normalize(mpn) — and is the UNIQUE constraint, NOT mpn alone: the same
    // MPN string can be made by different manufacturers, so uniqueness must include
    // the maker. `mpn`/`manufacturer` are kept raw for display.
    mpnKey: text('mpn_key').notNull().unique(),
    mpn: text('mpn').notNull(),
    manufacturer: text('manufacturer').notNull(),

    // Which provider's data filled this descriptive row (DigiKey -> Mouser -> ...
    // fallback). Records ownership so re-enrichment knows whom to refresh from and
    // whose values are shown when providers disagree. TEXT (not enum) to match
    // supplier_offers.source — adding a provider stays a data change.
    primarySource: text('primary_source'),

    // Description + classification (as returned by the enriching distributor).
    description: text('description'), // short line, e.g. "MOSFET P-CH 20V 3.7A SOT23"
    detailedDescription: text('detailed_description'), // long-form spec string
    category: text('category'),
    family: text('family'), // distributor family grouping
    series: text('series'), // manufacturer series, e.g. "HEXFET"
    packageCase: text('package_case'), // e.g. "TO-236-3, SC-59, SOT-23-3"
    lifecycleStatus: text('lifecycle_status'), // Active | Obsolete | NRND | ... (distributor strings vary; text, not enum)

    // Reference links / media (intrinsic to the part).
    datasheetUrl: text('datasheet_url'),
    imageUrl: text('image_url'),
    productUrl: text('product_url'), // canonical distributor product page

    // Compliance / trade classification — part-intrinsic, not tenant-specific.
    rohsStatus: text('rohs_status'),
    reachStatus: text('reach_status'),
    eccn: text('eccn'), // US export control number, e.g. "EAR99"
    htsusCode: text('htsus_code'), // US HTS classification, e.g. "8541.29.0055"

    // last_enriched_at is the freshness anchor for the catalog row itself;
    lastEnrichedAt: timestamp('last_enriched_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_components_mpn').on(t.mpn),
    index('idx_components_manufacturer').on(t.manufacturer),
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

    // Which distributor this offer came from. TEXT (not enum) so new providers are
    // additive: 'digikey' | 'mouser' | 'arrow' | 'lcsc' | ...
    source: text('source').notNull(),
    supplierPartNumber: text('supplier_part_number'), // the provider's own SKU

    // Money. currency is per-row (all breaks share it); unit_price is the base
    // (break qty 1) price, denormalized for cheap "cheapest offer" sorting without
    // unpacking the jsonb. Full tiers live in price_breaks.
    currency: text('currency'), // ISO 4217, e.g. "INR"
    unitPrice: numeric('unit_price'),
    // Normalized tiers: [{ qty, unitPrice, totalPrice? }] — numeric, symbol/string
    // stripped. Provider-native tiers are still recoverable from `raw`.
    priceBreaks: jsonb('price_breaks'),

    // Availability constraints, normalized to integers.
    stock: integer('stock'), // in-stock now
    moq: integer('moq'), // minimum order quantity
    leadTimeDays: integer('lead_time_days'), // ALWAYS days (weeks/other units converted)
    packaging: text('packaging'), // "Tray", "Tape & Reel", ...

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
