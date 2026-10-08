import type { OfferFlag } from '../../shared/constants/constants.js';
import type { NormalizedVariation, PriceBreak } from './providers/types.js';

/**
 * Per-line variation selection. A part comes back as several packaging variations
 * (Cut Tape, Tape & Reel, Tray…), each with its own MOQ, stock, and price tiers.
 * Given the LINE's quantity, this pure function picks the one to quote and prices
 * it at that quantity — so a line asking for 5 never gets a 2000-MOQ tray price.
 *
 * It classifies only the price/stock/MOQ axis; the provider-level `reason`
 * (not_found / errors) is decided upstream. `outOfStock` here means the chosen
 * variation has an EXPLICIT zero stock (caller maps it to reason `out_of_stock`);
 * a non-zero shortfall or a MOQ bump ride as `flags` on a still-priced offer.
 *
 * Decisions (see docs/10): missing MOQ → 1; missing stock stays UNKNOWN — never
 * treated as out-of-stock (only an explicit 0 is), so the variation is chosen on
 * price/MOQ alone; prefer a variation that can fulfil the qty; keep `adjustedQty`.
 */

/** The variation chosen for a line, priced at `adjustedQty`. */
export interface SelectedVariation {
  variation: NormalizedVariation;
  unitPrice: number; // price at the applicable tier for adjustedQty
  priceBreaks: PriceBreak[]; // the chosen variation's tiers, sorted ascending
  moq: number; // resolved (missing → 1)
  stock: number | null; // known stock; null when the provider didn't report it
  packaging?: string;
  supplierPartNumber?: string;
  adjustedQty: number; // the line qty, or the MOQ when it was bumped up
  outOfStock: boolean; // resolved stock is 0 → caller sets reason `out_of_stock`
  flags: OfferFlag[];
}

export type VariationSelection =
  | { kind: 'selected'; offer: SelectedVariation }
  // Part is real but no variation lists an orderable price → caller sets `no_price`.
  | { kind: 'no_price' };

/** A candidate with its fields resolved and priceable tiers extracted. */
interface Candidate {
  variation: NormalizedVariation;
  breaks: PriceBreak[]; // sorted ascending, unitPrice > 0 only
  moq: number;
  stock: number | undefined; // undefined = provider didn't report it (unknown)
}

/** A variation's usable tiers: positive prices, sorted ascending by break qty. */
const priceableBreaks = (v: NormalizedVariation): PriceBreak[] =>
  [...(v.priceBreaks ?? [])].filter((b) => b.unitPrice > 0).sort((a, b) => a.qty - b.qty);

/** Unit price for `qty`: the highest break whose qty ≤ `qty` (else the smallest). */
const priceAtQty = (breaks: PriceBreak[], qty: number): number => {
  let price = breaks[0]?.unitPrice ?? 0; // breaks is non-empty for a Candidate
  for (const b of breaks) {
    if (b.qty <= qty) price = b.unitPrice;
    else break; // sorted: once past qty, no earlier tier applies
  }
  return price;
};

// For the "more stock wins" tiebreak, rank a known stock above unknown (-1), so we
// prefer the variation we can actually confirm.
const stockRank = (c: Candidate): number => c.stock ?? -1;

/** Cheapest at `qty`; ties → more stock, then lower MOQ, then first seen. */
const cheapestAt = (pool: Candidate[], qty: number): Candidate =>
  pool.reduce((best, c) => {
    const cp = priceAtQty(c.breaks, qty);
    const bp = priceAtQty(best.breaks, qty);
    if (cp !== bp) return cp < bp ? c : best;
    if (stockRank(c) !== stockRank(best))
      return stockRank(c) > stockRank(best) ? c : best;
    return c.moq < best.moq ? c : best;
  });

/** Lowest MOQ (least over-buy); ties → cheaper at that MOQ, then more stock. */
const lowestMoq = (pool: Candidate[]): Candidate =>
  pool.reduce((best, c) => {
    if (c.moq !== best.moq) return c.moq < best.moq ? c : best;
    const cp = priceAtQty(c.breaks, c.moq);
    const bp = priceAtQty(best.breaks, best.moq);
    if (cp !== bp) return cp < bp ? c : best;
    return stockRank(c) > stockRank(best) ? c : best;
  });

export const selectVariation = (
  variations: NormalizedVariation[],
  qty: number,
): VariationSelection => {
  // Only variations we can actually price are candidates.
  const candidates: Candidate[] = variations
    .map((variation) => ({
      variation,
      breaks: priceableBreaks(variation),
      moq: variation.moq ?? 1,
      stock: variation.stock, // left as-is; undefined = unknown, NOT zero
    }))
    .filter((c) => c.breaks.length > 0);

  if (candidates.length === 0) return { kind: 'no_price' };

  const eligible = candidates.filter((c) => c.moq <= qty);
  const flags: OfferFlag[] = [];
  let chosen: Candidate;
  let adjustedQty: number;

  if (eligible.length > 0) {
    // Orderable at the requested qty. Prefer variations that can fully fulfil it
    // (stock ≥ qty) over cheaper ones that can't; fall back to all eligible when
    // none can (the shortfall then surfaces as insufficient_stock below).
    adjustedQty = qty;
    // Tiered by availability: prefer variations that can fully fulfil the qty
    // (unknown stock counts as available), then any with SOME stock, and only if
    // nothing has stock fall through to a zero-stock (out_of_stock) pick. Cheapest
    // within the best available tier.
    const fulfillable = eligible.filter((c) => c.stock == null || c.stock >= qty);
    const partial = eligible.filter((c) => c.stock != null && c.stock > 0);
    const pool =
      fulfillable.length > 0 ? fulfillable : partial.length > 0 ? partial : eligible;
    chosen = cheapestAt(pool, adjustedQty);
  } else {
    // Every MOQ exceeds the line qty, so we must over-buy to some variation's MOQ.
    // Prefer one with stock (unknown counts as available), then least over-buy
    // (lowest MOQ); only fall to a zero-stock pick when nothing has stock.
    const withStock = candidates.filter((c) => c.stock == null || c.stock > 0);
    chosen = lowestMoq(withStock.length > 0 ? withStock : candidates);
    adjustedQty = chosen.moq;
    flags.push('qty_bumped_to_moq');
  }

  // Only an EXPLICIT zero is out-of-stock; unknown stock makes no availability claim.
  const outOfStock = chosen.stock === 0;
  // A known shortfall (but not zero) is a flag on a still-priced offer.
  if (!outOfStock && chosen.stock != null && chosen.stock < adjustedQty) {
    flags.push('insufficient_stock');
  }

  return {
    kind: 'selected',
    offer: {
      variation: chosen.variation,
      unitPrice: priceAtQty(chosen.breaks, adjustedQty),
      priceBreaks: chosen.breaks,
      moq: chosen.moq,
      stock: chosen.stock ?? null,
      packaging: chosen.variation.packaging,
      supplierPartNumber: chosen.variation.supplierPartNumber,
      adjustedQty,
      outOfStock,
      flags,
    },
  };
};
