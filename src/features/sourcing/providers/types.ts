import type { ReportedCategory } from '../../distributor-categories/index.js';
import type { OfferReason, OfferSource } from '../../../shared/constants/constants.js';

/**
 * Normalized shapes every distributor provider maps into, so the rest of the
 * component-sourcing pipeline (cache, enrichment, quoting) is provider-agnostic.
 * Raw payloads keep their native shape only inside each provider's mapper.
 */

/** A single quantity-price tier, normalized. Currency lives on the offer. */
export interface PriceBreak {
  qty: number;
  unitPrice: number;
  totalPrice?: number;
}

/**
 * One packaging option of a part (DigiKey "ProductVariation": Cut Tape, Tape &
 * Reel, Tray…), each with its OWN minimum order qty, stock, and price-break tiers.
 * A provider returns every variation; the per-line `selectVariation` picks the one
 * that fits the line's quantity. Currency is offer-level (same across a part's
 * variations), so it is not repeated here. Lead time is product-level too.
 */
export interface NormalizedVariation {
  supplierPartNumber?: string;
  packaging?: string;
  moq?: number;
  stock?: number;
  priceBreaks?: PriceBreak[]; // provider order; selector sorts before reading
}

/**
 * Part-intrinsic fields a provider returns, destined for the `components` row.
 * Only identity is guaranteed; providers vary in what else they populate.
 */
export interface NormalizedComponent {
  mpn: string;
  manufacturer: string;
  description?: string;
  detailedDescription?: string;
  category?: string;
  family?: string;
  lifecycleStatus?: string;
  datasheetUrl?: string;
  imageUrl?: string;
  productUrl?: string;
  rohsStatus?: string;
  reachStatus?: string;
  /**
   * The supplier's own moisture-sensitivity wording, verbatim — `5A  (24 Hours)`. Kept as text
   * here rather than resolved to a level, because a provider mapper has no database: the
   * enrichment service turns it into a `global_msl_levels` row, and stores both.
   */
  mslRaw?: string;
  eccn?: string;
  htsusCode?: string;
  /**
   * The distributor's category for the part, as it reported it: DigiKey's whole path with ids,
   * or Mouser's one leaf name. Recorded into `distributor_categories` and linked from the
   * catalogue row, which is how a part's material category is worked out.
   */
  distributorCategory?: ReportedCategory;
}

/**
 * One provider's outcome for an MPN. The provider classifies only what it alone can
 * see — whether the part exists and whether the call succeeded:
 *   - null            -> found: `variations` (+ `component`) are set. It does NOT
 *                        decide out_of_stock / no_price / MOQ — those are
 *                        quantity-relative and decided per line by `selectVariation`.
 *   - 'not_found'     -> provider doesn't carry it (no component/variations)
 *   - transient codes -> the API failed (no component/variations) — safe to retry
 * `currency` and `leadTimeDays` are offer/product-level (shared across variations).
 * `stock` is the product-level total available (DigiKey QuantityAvailable / Mouser
 * AvailabilityInStock) — used only to disambiguate a no-priceable-variation part:
 * an explicit 0 there means out-of-stock, anything else (or unknown) is unpriceable.
 * `raw` is the untouched payload, kept for provenance and the cache.
 */
export interface ProviderResult {
  reason: OfferReason | null;
  component?: NormalizedComponent;
  variations?: NormalizedVariation[];
  currency?: string;
  leadTimeDays?: number;
  stock?: number; // product-level total available; undefined = unknown, NOT zero
  raw?: unknown;
}

/**
 * A distributor integration. `fetch` never throws for an expected failure — it
 * returns a ProviderResult whose `reason` says what happened (see above), so one
 * bad provider is just one cell, not an aborted line.
 */
export interface Provider {
  readonly source: OfferSource;
  isConfigured(): boolean;
  fetch(mpn: string): Promise<ProviderResult>;
}
