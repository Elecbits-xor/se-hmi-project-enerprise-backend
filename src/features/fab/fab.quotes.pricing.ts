import type {
  FabCostLine,
  QuotePackagingSnapshot,
  QuoteUomSnapshot,
} from '../../db/schema/index.js';
import {
  MAX_AMOUNT_PAISE,
  applyBps,
  toDecimal,
  toPaise,
} from '../../shared/helpers/money.js';
import type { FabCostLineInput } from './fab.quotes.schema.js';

/**
 * Fabrication quote pricing — pure, exact, and the only place fab quote money is computed.
 *
 * The arithmetic itself lives in `shared/helpers/money`, shared with box build and assembly:
 * every service's MCMA chain rounds the same way, and two copies of `applyBps` is two rounding
 * rules waiting to disagree. What stays here is what is fabrication-specific — the uplift block
 * assembly and box build do not carry.
 */

/** Basis points per whole percent, for the two duty rates that arrive as percentages. */
const BPS_PER_PERCENT = 100;

/**
 * A line whose UOM and packaging have already been looked up and frozen.
 *
 * Pricing stays pure, so it cannot read the global catalogues itself. The service resolves the
 * ids first — which is also where an unknown or retired UOM is refused — and hands the snapshots
 * down.
 */
export type ResolvedFabCostLineInput = Omit<FabCostLineInput, 'uomId' | 'packagingId'> & {
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
};

/**
 * The MCMA chain for one board, per unit.
 *
 *     sourcedUnitCost
 *       + freight + insurance  -> the assessable (CIF) value
 *       + BCD                  -> a rate ON the assessable value
 *       + SWS                  -> a rate ON THE DUTY, not on the board
 *       + inland
 *       = landedUnitCost
 *
 * ONE CURRENCY throughout — the offer's own. Whatever JLCPCB priced in, the uplifts are applied
 * in that same currency, so nothing here mixes monies and no exchange rate belongs in the chain.
 * Converting is a separate decision taken at ORDER time, at the checkout boundary that already
 * does it and can record a rate of the day against a real transaction.
 *
 * Rounding happens ONCE, at the end, on the landed figure. Rounding each uplift as it is added
 * would compound four roundings into a per-unit price the line total cannot be reconciled from.
 */
const landedUnit = (line: ResolvedFabCostLineInput): bigint => {
  const assessable =
    toPaise(line.sourcedUnitCost) + toPaise(line.freight) + toPaise(line.insurance);

  const bcd = applyBps(assessable, line.basicCustomsDutyPct * BPS_PER_PERCENT);
  // On the duty, not on the board.
  const sws = applyBps(bcd, line.socialWelfareSurchargePct * BPS_PER_PERCENT);

  return assessable + bcd + sws + toPaise(line.inland);
};

/**
 * Price an offer from its lines, per LINE.
 *
 * Markup is applied to each line's LANDED unit cost and rounded there, so the buyer is shown
 * `quantity × quotedUnitPrice` and can multiply it out. Marking up the summed cost instead
 * leaves a unit price that does not reconcile with the amount beside it.
 *
 * Tax is NOT applied here: it is one rate on the whole offer, so `totalQuotedAmount` is the
 * SUBTOTAL and `priceFabTax` turns it into the total.
 */
export const priceFabOfferLines = (costBreakdown: ResolvedFabCostLineInput[]) => {
  const priced: FabCostLine[] = costBreakdown.map((line) => {
    const landed = landedUnit(line);
    const quotedUnit = landed + applyBps(landed, line.marginBps);

    return {
      uom: line.uom,
      packaging: line.packaging,
      label: line.label,
      quantity: line.quantity,
      // Normalised to two places on the way in, so "107.5" reads back as "107.50".
      sourcedUnitCost: toDecimal(toPaise(line.sourcedUnitCost)),
      freight: toDecimal(toPaise(line.freight)),
      insurance: toDecimal(toPaise(line.insurance)),
      basicCustomsDutyPct: line.basicCustomsDutyPct,
      socialWelfareSurchargePct: line.socialWelfareSurchargePct,
      inland: toDecimal(toPaise(line.inland)),
      landedUnitCost: toDecimal(landed),
      marginBps: line.marginBps,
      quotedUnitPrice: toDecimal(quotedUnit),
      amortization: line.amortization,
      ...(line.taxCode === undefined ? {} : { taxCode: line.taxCode }),
      ...(line.description === undefined ? {} : { description: line.description }),
    };
  });

  // One pass per figure, each Σ quantity × its own unit column.
  const sum = (pick: (l: FabCostLine) => string) =>
    priced.reduce((acc, l) => acc + BigInt(l.quantity) * toPaise(pick(l)), 0n);

  const totalSourcedCost = sum((l) => l.sourcedUnitCost);
  const totalLandedCost = sum((l) => l.landedUnitCost);
  const totalQuotedAmount = sum((l) => l.quotedUnitPrice);

  return {
    // All three are in the offer's own currency — see `landedUnit`. Sourced is vendor-side only.
    totalSourcedCost: toDecimal(totalSourcedCost),
    totalLandedCost: toDecimal(totalLandedCost),
    // The residual against LANDED, so the three figures add up however the rows round.
    totalMargin: toDecimal(totalQuotedAmount - totalLandedCost),
    totalQuotedAmount: toDecimal(totalQuotedAmount),
    costBreakdown: priced,
    isPositive: totalQuotedAmount > 0n,
    fits: totalQuotedAmount <= MAX_AMOUNT_PAISE,
  };
};

/**
 * Tax the offer: ONE rate, applied once, to the whole subtotal — the same shape assembly and box
 * build use. A fabrication job is invoiced as a single supply, not one invoice per line.
 *
 * `tax` is a rounded product, which is why it is returned (and stored) rather than re-derived:
 * that leaves `total = subtotal + tax` as exact addition.
 */
export const priceFabTax = (subtotalAmount: string, taxRateBps: number) => {
  const subtotal = toPaise(subtotalAmount);
  const tax = applyBps(subtotal, taxRateBps);
  const total = subtotal + tax;

  return {
    subtotalAmount: toDecimal(subtotal),
    taxAmount: toDecimal(tax),
    totalAmount: toDecimal(total),
    fits: total <= MAX_AMOUNT_PAISE,
  };
};
