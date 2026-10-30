import type {
  QuoteCostLine,
  QuotePackagingSnapshot,
  QuoteUomSnapshot,
} from '../../db/schema/index.js';
import {
  MAX_AMOUNT_PAISE,
  applyBps,
  toDecimal,
  toPaise,
} from '../../shared/helpers/money.js';
import type { BoxBuildQuoteCostLineInput } from './boxbuild.quotes.schema.js';

/**
 * Box build quote pricing — pure, exact, and the only place box build quote money is computed.
 *
 * The arithmetic itself lives in `shared/helpers/money`: every service's MCMA chain rounds the
 * same way, and two copies of `applyBps` is two rounding rules waiting to disagree. What stays
 * here is what is box-build-specific — the shape of a sub-line and how a category reduces.
 */

/**
 * A sub-line whose UOM and packaging have already been looked up and frozen.
 *
 * Pricing stays pure, so it cannot read the global catalogues itself. The service resolves the
 * ids first — which is also where an unknown or retired UOM is refused — and hands the snapshots
 * down. `uomId` / `packagingId` do not survive into here: once resolved, the snapshot IS the
 * value.
 */
export type ResolvedCostLineInput = Omit<
  BoxBuildQuoteCostLineInput,
  'uomId' | 'packagingId'
> & {
  uom: QuoteUomSnapshot;
  packaging: QuotePackagingSnapshot | null;
};

/**
 * The buyer's unit price from a landed unit cost and a markup: `landed × (1 + bps/10000)`,
 * rounded half-up once. The one rule a quoted unit is worked out by — `priceLine` below and a
 * costing sheet's customer prices (boxbuild.costing.client.ts) both call it, so the prices a
 * customer is shown beside an offer cannot drift from the lines the offer holds.
 */
export const quotedUnitPaise = (landed: bigint, marginBps: number): bigint =>
  landed + applyBps(landed, marginBps);

/**
 * Price one category from its working, per SUB-LINE.
 *
 * Markup is applied to each sub-line's UNIT cost, not to the category's summed cost. That is the
 * whole point: the buyer is shown `quantity × quotedUnitPrice` and must be able to multiply it
 * out. Marking up the sum instead leaves a unit price that does not reconcile with the line
 * amount beside it, which is the first thing anyone checks.
 *
 *     sourcedUnitCost  ->  landedUnitCost  ->  quotedUnitPrice  ->  × quantity
 *                          (+ MCMA uplifts)    (+ margin)
 *
 * `landedUnitCost` equals `sourcedUnitCost` for box build, which applies no uplifts. It is
 * carried anyway so margin attaches to the landed figure in every service (note 62 §1).
 *
 * `totalMargin` is the RESIDUAL `totalQuotedAmount − totalLandedCost`, not its own rounded
 * product, so the table's CHECK (`quoted = landed + margin`) is exact. Note it is against
 * LANDED, not sourced: margin is a markup on the landed cost, and the two only coincide while
 * box build has no uplifts. Rounding happens once, on each unit price, never again on the way
 * up.
 *
 * `fits` is false when the total would not fit its column, which the caller must refuse rather
 * than let the database reject.
 */
export const priceLine = (input: { costBreakdown: ResolvedCostLineInput[] | null }) => {
  const priced: QuoteCostLine[] | null =
    input.costBreakdown?.map((line) => {
      // No uplifts in box build, so landed IS sourced. Written as its own step rather than
      // collapsed, so adding an uplift later is an edit here and nowhere else.
      const sourced = toPaise(line.sourcedUnitCost);
      const landed = sourced;
      const quotedUnit = quotedUnitPaise(landed, line.marginBps);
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
    }) ?? null;

  // One pass per figure, each Σ quantity × its own unit column. Named for which side of the
  // markup they sit on, so nothing downstream has to remember whether "cost" meant buy or sell.
  const sum = (pick: (l: QuoteCostLine) => string) =>
    (priced ?? []).reduce((acc, l) => acc + BigInt(l.quantity) * toPaise(pick(l)), 0n);

  const totalSourcedCost = sum((l) => l.sourcedUnitCost);
  const totalLandedCost = sum((l) => l.landedUnitCost);
  const totalQuotedAmount = sum((l) => l.quotedUnitPrice);

  return {
    totalSourcedCost: toDecimal(totalSourcedCost),
    totalLandedCost: toDecimal(totalLandedCost),
    // The residual against LANDED, not sourced — margin is a markup on the landed cost, so this
    // is the figure the table's CHECK holds.
    totalMargin: toDecimal(totalQuotedAmount - totalLandedCost),
    totalQuotedAmount: toDecimal(totalQuotedAmount),
    costBreakdown: priced,
    fits: totalQuotedAmount <= MAX_AMOUNT_PAISE,
  };
};

/**
 * Price the whole sheet from its saved lines: subtotal is Σ line totals, and tax is ONE rate
 * applied once to the subtotal — summing per-line tax would add a rounding step per line and let
 * the printed tax drift from `subtotal × rate`.
 */
export const priceSheet = (lineTotals: string[], taxRateBps: number) => {
  const subtotal = lineTotals.reduce((sum, total) => sum + toPaise(total), 0n);
  const tax = applyBps(subtotal, taxRateBps);
  const total = subtotal + tax;

  return {
    subtotalAmount: toDecimal(subtotal),
    taxAmount: toDecimal(tax),
    totalAmount: toDecimal(total),
    fits: total <= MAX_AMOUNT_PAISE,
  };
};
