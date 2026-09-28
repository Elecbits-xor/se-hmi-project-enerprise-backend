import type {
  AssemblyCostLine,
  QuotePackagingSnapshot,
  QuoteUomSnapshot,
} from '../../db/schema/index.js';
import {
  MAX_AMOUNT_PAISE,
  applyBps,
  toDecimal,
  toPaise,
} from '../../shared/helpers/money.js';
import type { AssemblyCostLineInput } from './assembly.quotes.schema.js';

/**
 * Assembly quote pricing — pure, exact, and the only place assembly quote money is computed.
 *
 * The arithmetic itself lives in `shared/helpers/money`, shared with box build: every service's
 * MCMA chain rounds the same way, and two copies of `applyBps` is two rounding rules waiting to
 * disagree. What stays here is what is assembly-specific — the shape of a sub-line and how an
 * offer reduces.
 */

/**
 * A sub-line whose UOM and packaging have already been looked up and frozen.
 *
 * Pricing stays pure, so it cannot read the global catalogues itself. The service resolves the
 * ids first — which is also where an unknown or retired UOM is refused — and hands the snapshots
 * down. `uomId` / `packagingId` do not survive into here: once resolved, the snapshot IS the
 * value.
 */
export type ResolvedAssemblyCostLineInput = Omit<
  AssemblyCostLineInput,
  'uomId' | 'packagingId'
> & {
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
};

/**
 * Price an offer from its working, per SUB-LINE.
 *
 * Markup is applied to each sub-line's UNIT cost, not to the offer's summed cost. That is the
 * whole point: the buyer is shown `quantity × quotedUnitPrice` and must be able to multiply it
 * out. Marking up the sum instead leaves a unit price that does not reconcile with the line
 * amount beside it, which is the first thing anyone checks.
 *
 *     sourcedUnitCost  ->  landedUnitCost  ->  quotedUnitPrice  ->  × quantity
 *                          (+ MCMA uplifts)    (+ margin)
 *
 * `landedUnitCost` equals `sourcedUnitCost` for assembly, which applies no uplifts. It is
 * carried anyway so margin attaches to the landed figure in every service (note 62 §1).
 *
 * `totalMargin` is the RESIDUAL `totalQuotedAmount − totalLandedCost`, not its own rounded
 * product, so the three figures add up exactly however the individual rows round. Rounding
 * happens once, on each unit price, never again on the way up.
 *
 * There is no tax here: an assembly offer carries none, so its total IS its subtotal. `fits` is
 * false when the total would not fit `numeric(14,2)`, which the caller must refuse rather than
 * let the database reject.
 */
export const priceAssemblyOffer = (costBreakdown: ResolvedAssemblyCostLineInput[]) => {
  const priced: AssemblyCostLine[] = costBreakdown.map((line) => {
    // No uplifts in assembly, so landed IS sourced. Written as its own step rather than
    // collapsed, so adding an uplift later is an edit here and nowhere else.
    const sourced = toPaise(line.sourcedUnitCost);
    const landed = sourced;
    const quotedUnit = landed + applyBps(landed, line.marginBps);
    return {
      uom: line.uom,
      packaging: line.packaging,
      label: line.label,
      quantity: line.quantity,
      // Normalised to two places on the way in, so "107.5" reads back as "107.50".
      sourcedUnitCost: toDecimal(sourced),
      landedUnitCost: toDecimal(landed),
      marginBps: line.marginBps,
      quotedUnitPrice: toDecimal(quotedUnit),
      amortization: line.amortization,
      ...(line.taxCode === undefined ? {} : { taxCode: line.taxCode }),
      ...(line.description === undefined ? {} : { description: line.description }),
    };
  });

  // One pass per figure, each Σ quantity × its own unit column. Named for which side of the
  // markup they sit on, so nothing downstream has to remember whether "cost" meant buy or sell.
  const sum = (pick: (l: AssemblyCostLine) => string) =>
    priced.reduce((acc, l) => acc + BigInt(l.quantity) * toPaise(pick(l)), 0n);

  const totalSourcedCost = sum((l) => l.sourcedUnitCost);
  const totalLandedCost = sum((l) => l.landedUnitCost);
  const totalQuotedAmount = sum((l) => l.quotedUnitPrice);

  return {
    totalSourcedCost: toDecimal(totalSourcedCost),
    totalLandedCost: toDecimal(totalLandedCost),
    // The residual against LANDED, not sourced — margin is a markup on the landed cost, and the
    // two only coincide while assembly has no uplifts.
    totalMargin: toDecimal(totalQuotedAmount - totalLandedCost),
    totalQuotedAmount: toDecimal(totalQuotedAmount),
    costBreakdown: priced,
    isPositive: totalQuotedAmount > 0n,
    fits: totalQuotedAmount <= MAX_AMOUNT_PAISE,
  };
};
