import { z } from '../zod.js';

/**
 * Exact decimal money arithmetic, shared by every quoting service.
 *
 * Every figure is integer paise in BigInt. Amounts arrive and leave as 2dp decimal strings and
 * nothing in between is a float: a sub-line's quantity times its unit cost can outgrow
 * `Number.MAX_SAFE_INTEGER` long before it outgrows a `numeric(14,2)` column, and a float sum of
 * sub-lines is not guaranteed to equal the total printed beneath them.
 *
 * Rounding is half-up and happens once per derived figure — a line's margin, a sheet's tax —
 * never on the way through. For these non-negative amounts that is what Postgres `ROUND()` on
 * numeric does, so a figure recomputed in SQL would agree.
 *
 * This lives in `shared` rather than in one feature because MCMA gives box build, assembly,
 * component sourcing and fabrication the SAME pricing chain
 * (`sourced -> landed -> quoted -> × quantity`). Two copies of `applyBps` is two rounding rules
 * waiting to disagree, and the figure they would disagree about is the one the customer is
 * charged.
 */

/**
 * A rupee amount to two places, as returned. Money is a 2dp decimal STRING on the wire, never a
 * JSON number: a float does not survive multiplying and summing sub-lines exactly, and a
 * sheet's printed lines must add up to its printed total.
 */
export const moneySchema = z.string().openapi({ example: '35757.00' });

/**
 * A money amount a client sends: non-negative, at most 12 whole digits and 2 decimals — what a
 * `numeric(14,2)` column can hold. "107", "107.5" and "107.50" are all accepted, and all come
 * back normalised to "107.50".
 */
export const moneyInputSchema = z
  .string()
  .regex(
    /^\d{1,12}(\.\d{1,2})?$/,
    'must be a non-negative amount with at most 2 decimal places',
  )
  .openapi({ example: '107.50' });

/** The largest amount a `numeric(14,2)` column holds, in paise. */
export const MAX_AMOUNT_PAISE = 99_999_999_999_999n;

/** "107.5" -> 10750n. The input must already be a validated non-negative decimal of <= 2 places. */
export const toPaise = (decimal: string): bigint => {
  const [whole, fraction = ''] = decimal.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};

/** 10750n -> "107.50". */
export const toDecimal = (paise: bigint): string =>
  `${paise / 100n}.${(paise % 100n).toString().padStart(2, '0')}`;

/** `paise × bps / 10000`, rounded half-up. */
export const applyBps = (paise: bigint, bps: number): bigint =>
  (paise * BigInt(bps) + 5_000n) / 10_000n;

/**
 * `quantity × amount`, exactly. Used wherever a row total is derived for display — a customer
 * DTO, a PO line — and must not reach for floats to get it: `8 × "7654.00"` in JS arithmetic is
 * how a quote ends up a paisa out from the total printed above it.
 */
export const multiplyMoney = (amount: string, quantity: number): string =>
  toDecimal(BigInt(quantity) * toPaise(amount));
