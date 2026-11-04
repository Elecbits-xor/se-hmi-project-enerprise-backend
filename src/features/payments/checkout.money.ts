import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { CURRENCIES, type Currency } from '../../shared/constants/constants.js';
import { createFxRepository, createFxService, type FxRate } from '../fx/index.js';

/**
 * Turning a quoted amount into what the customer is charged.
 *
 * One converter, used by every checkout contributor, because the alternative has already cost real
 * money: box build multiplied its total by 100 and never read the offer's currency, so a USD quote
 * was billed as rupees — roughly a ninety-fifth of the price, silently. A shared step cannot be
 * skipped by a service that forgets it exists.
 *
 * **The rate is resolved once per SEGMENT, per currency.** The checkout core builds a contributor
 * per service segment, so each gets its own converter and its own cache — within a segment every
 * line is billed on one rate, which is what a hundred-line component basket needs. Across segments
 * the reads are milliseconds apart on the same stored row, so they agree in practice; if that ever
 * has to be a guarantee, the converter moves onto the checkout context.
 *
 * **Rounding: multiply first, round last.** Rounding a unit price and then multiplying multiplies
 * the residue by the quantity; ten thousand units of a cent-priced part came to ₹25 short that way.
 * And where a line has several amounts — a subtotal and a tax — convert each ONCE and derive the
 * third from them, so the line's own arithmetic holds: `lineTotal` must equal
 * `taxableAmount + taxAmount`, and three independent roundings can break that by a paisa.
 */

/** What every order line records about how its rupee figure was reached. Without the DAY and the
 *  SOURCE, the rate is a number nobody can check — and "why was this billed at 95.96" has to be
 *  answerable months later, on an invoice, to a customer. */
export type FxProvenance = {
  /** The currency the vendor quoted in. */
  currency: string;
  /** The quoted amount, in the quote's own currency, exactly as stored. */
  amount: string;
  /** What that amount IS: component sourcing quotes a price per unit, the rest quote the job.
   *  Without this a reader has to know the service to interpret `amount`. */
  amountBasis: 'unit' | 'line';
  fxRate: number;
  fxAsOf: string;
  fxSource: string;
  settlementCurrency: string;
};

/**
 * An offer's currency code, normalised and checked against what we can bill.
 *
 * Split out of `rateFor` because the settlement currency is now DERIVED from the basket: a
 * contributor has to know the code before it can build the converter that bills in it, and the
 * two must refuse identically — one validation, called twice, rather than two that can drift.
 *
 * A missing currency is refused, not assumed. An unmarked offer billed on a guessed code is the
 * ninety-fivefold error this module exists to prevent.
 */
export const assertBillableCurrency = (currency: string | null | undefined): Currency => {
  const code = currency?.trim().toUpperCase();
  if (!code) {
    throw createError(422, 'This quote has no currency, so it cannot be billed', {
      code: 'OFFER_CURRENCY_MISSING',
    });
  }
  if (!(CURRENCIES as readonly string[]).includes(code)) {
    throw createError(422, `Cannot bill a quote priced in ${code}`, {
      code: 'CURRENCY_NOT_SUPPORTED',
      details: { currency: code, supported: CURRENCIES },
    });
  }
  return code as Currency;
};

/**
 * @param settlementCurrency what the order will be DENOMINATED in — normally the basket's own
 * currency, so the conversion below is an identity and the customer is charged the figure their
 * quote states. It stays a parameter rather than a constant because the seam is the whole point:
 * settling a dollar basket in rupees is one argument away, and the provenance frozen on every
 * line records which way it went.
 */
export const createCheckoutMoney = (db: DbClient, settlementCurrency: Currency) => {
  const fx = createFxService({ repo: createFxRepository(db) });
  // Per-checkout cache: one resolution per currency, so every line agrees and the basket costs one
  // query rather than one per line.
  const rates = new Map<string, FxRate>();

  /**
   * The rate to bill this currency at. Refuses rather than guesses: an unknown currency, or one
   * with no stored rate, or a rate old enough to be wrong, are all things a screen may tolerate and
   * an invoice may not.
   */
  const rateFor = async (currency: string | null | undefined): Promise<FxRate> => {
    const code = assertBillableCurrency(currency);

    const cached = rates.get(code);
    if (cached) return cached;

    // Throws 422 FX_RATE_MISSING / FX_RATE_STALE — the refusals belong to the FX service, so every
    // caller gets the same answer to "can this be converted today". When the basket settles in its
    // own currency the service short-circuits to an identity rate and never reads the table, which
    // is why billing a dollar quote in dollars needs no USD->USD row to exist.
    const rate = await fx.getRateForCharge(code, settlementCurrency);
    rates.set(code, rate);
    return rate;
  };

  /**
   * A quoted amount as integer minor units of the settlement currency, rounded ONCE.
   *
   * `quantity` is part of the multiplication rather than applied afterwards, so a per-unit price
   * never rounds before it is scaled.
   */
  const toMinorUnits = (
    amount: string | number | null,
    rate: FxRate,
    quantity = 1,
  ): number => {
    const minor = Math.round(Number(amount ?? 0) * quantity * rate.rate * 100);
    // A NaN or an absurd figure would otherwise travel as far as the order total and surface as a
    // generic "bad total", naming nothing. Refusing here names the amount that caused it.
    if (!Number.isSafeInteger(minor) || minor < 0) {
      throw createError(422, `Cannot bill ${String(amount)} ${rate.fromCurrency}`, {
        code: 'AMOUNT_NOT_BILLABLE',
        details: { amount: String(amount), quantity, currency: rate.fromCurrency },
      });
    }
    return minor;
  };

  /** The provenance block to freeze onto the order line. */
  const provenance = (
    amount: string | number | null,
    rate: FxRate,
    amountBasis: FxProvenance['amountBasis'] = 'line',
  ): FxProvenance => ({
    currency: rate.fromCurrency,
    amount: String(amount ?? 0),
    amountBasis,
    fxRate: rate.rate,
    fxAsOf: rate.asOf,
    fxSource: rate.source,
    settlementCurrency,
  });

  return { rateFor, toMinorUnits, provenance };
};
