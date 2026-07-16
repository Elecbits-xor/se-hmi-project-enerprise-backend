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
  source: string;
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

/** One provider's answer for an MPN: the part plus its offer. */
export interface ProviderResult {
  component: NormalizedComponent;
  offer: NormalizedOffer;
}

/**
 * A distributor integration. `fetch` throws on a transient failure (network,
 * auth, 5xx — the caller should retry) and returns `null` when the provider
 * definitively does not carry the MPN (a real "not found", never retried as an
 * error).
 */
export interface Provider {
  readonly source: string;
  isConfigured(): boolean;
  fetch(mpn: string): Promise<ProviderResult | null>;
}
