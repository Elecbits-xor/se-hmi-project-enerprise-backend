import type { QuoteCostLine } from '../../db/schema/index.js';
import type { BoxBuildQuoteCostLineInput } from './boxbuild.quotes.schema.js';

/**
 * Box build quote pricing — pure, exact, and the only place quote money is computed.
 *
 * Every figure is integer paise in BigInt. Amounts arrive and leave as 2dp decimal strings and
 * nothing in between is a float: a sub-line's quantity times its unit cost can outgrow
 * Number.MAX_SAFE_INTEGER long before it outgrows a numeric(14,2) column, and a float sum of
 * sub-lines is not guaranteed to equal the total printed beneath them.
 *
 * Rounding is half-up and happens once per derived figure — a line's margin, the sheet's tax —
 * never on the way through. For these non-negative amounts that is what Postgres ROUND() on
 * numeric does, so a figure recomputed in SQL would agree.
 */

// The largest amount a numeric(14,2) column holds, in paise.
const MAX_AMOUNT_PAISE = 99_999_999_999_999n;

/** "107.5" -> 10750n. The input is already validated as a non-negative decimal of <= 2 places. */
const toPaise = (decimal: string): bigint => {
  const [whole, fraction = ''] = decimal.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};

/** 10750n -> "107.50". */
const toDecimal = (paise: bigint): string =>
  `${paise / 100n}.${(paise % 100n).toString().padStart(2, '0')}`;

/** `paise × bps / 10000`, rounded half-up. */
const applyBps = (paise: bigint, bps: number): bigint =>
  (paise * BigInt(bps) + 5_000n) / 10_000n;

/**
 * Price one category from its working. Cost is Σ `quantity × unitCost` over the sub-lines (none
 * means the category is priced at nothing); margin is a markup on that cost. `fits` is false when
 * the total would not fit its column, which the caller must refuse rather than let the database
 * reject.
 */
export const priceLine = (input: {
  costBreakdown: BoxBuildQuoteCostLineInput[] | null;
  marginBps: number;
}) => {
  const cost = (input.costBreakdown ?? []).reduce(
    (sum, line) => sum + BigInt(line.quantity) * toPaise(line.unitCost),
    0n,
  );
  const margin = applyBps(cost, input.marginBps);
  const total = cost + margin;

  // Unit costs are stored normalised to two places, so "107.5" reads back as "107.50".
  const costBreakdown: QuoteCostLine[] | null =
    input.costBreakdown?.map((line) => ({
      ...line,
      unitCost: toDecimal(toPaise(line.unitCost)),
    })) ?? null;

  return {
    costAmount: toDecimal(cost),
    marginAmount: toDecimal(margin),
    totalAmount: toDecimal(total),
    costBreakdown,
    fits: total <= MAX_AMOUNT_PAISE,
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
