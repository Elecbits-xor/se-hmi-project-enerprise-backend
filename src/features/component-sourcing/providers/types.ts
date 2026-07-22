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
  eccn?: string;
  htsusCode?: string;
}

/** Per-provider price/stock, destined for a `supplier_offers` row. */
export interface NormalizedOffer {
  source: OfferSource;
  supplierPartNumber?: string;
  currency?: string;
  unitPrice?: number;
  priceBreaks?: PriceBreak[];
  stock?: number;
  moq?: number;
  leadTimeDays?: number;
  packaging?: string;
  raw: unknown; // untouched provider payload, kept for provenance
}

/**
 * One provider's outcome for an MPN. `reason` classifies it — and only the
 * provider can, since it alone sees the HTTP status and the stock:
 *   - null            -> priced: a real, in-stock offer (component + offer set)
 *   - 'out_of_stock'  -> carried but unavailable (component + offer still set)
 *   - 'not_found'     -> provider doesn't carry it (no component/offer)
 *   - transient codes -> the API failed (no component/offer) — safe to retry
 * The service writes `reason` straight onto bom_quote_offers.reason.
 */
export interface ProviderResult {
  reason: OfferReason | null;
  component?: NormalizedComponent;
  offer?: NormalizedOffer;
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
