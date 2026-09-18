import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import {
  CURRENCIES,
  DEFAULT_PAYMENT_CURRENCY,
} from '../../shared/constants/constants.js';
import { fetchRate, istDate } from './fx.provider.js';
import type { FxRepository } from './fx.repository.js';
import type { FxRateDto } from './fx.schema.js';

/**
 * Exchange rates: what a stored rate means, and the rules for trusting one.
 *
 * Two callers, one source of truth. The nightly worker WRITES a day's rate; every screen and the
 * checkout READ the newest stored one. Nothing converts against a live third-party call, so a
 * provider outage cannot break a page, and two people looking at the same order on the same day
 * see the same number.
 *
 * We store USD→INR and derive INR→USD from it, rather than fetching both. One stored number
 * cannot disagree with itself, and an inverted pair fetched separately eventually would.
 */

/** How far a stored rate may be behind today before a screen should say so. Weekends and public
 *  holidays publish nothing, so a Monday morning legitimately reads Friday's rate — three days is
 *  a long weekend, and anything past it means the job has actually stopped. */
export const FX_RATE_STALE_AFTER_DAYS = 3;

/** The pair we actually fetch: 1 USD = <rate> INR. Everything else is derived (INR→USD is its
 *  reciprocal) or trivial (INR→INR is 1). */
export const FX_FROM_CURRENCY = 'USD';
export const FX_TO_CURRENCY = DEFAULT_PAYMENT_CURRENCY;

/** The published shape, inferred from the response schema rather than restated — a second
 *  declaration of the same six fields is a second thing to keep in step (CLAUDE.md §14). */
export type FxRate = FxRateDto;

/** Decimal places a published rate carries — the scale of `fx_rates.rate`, so a derived rate never
 *  claims precision the stored one does not have. Not a display choice: two places would make a
 *  small INR->USD rate wrong by a fifth of a percent. */
const RATE_DECIMALS = 8;

const roundTo = (value: number, decimals: number): number =>
  Number(value.toFixed(decimals));

const daysBetween = (fromIsoDate: string, toIsoDate: string): number =>
  Math.round(
    (Date.parse(`${toIsoDate}T00:00:00Z`) - Date.parse(`${fromIsoDate}T00:00:00Z`)) /
      86_400_000,
  );

/** A rate must not be wildly different from the one we already hold. A 10% overnight move in
 *  USD/INR has not happened in decades, so a jump that large is a broken feed, not news.
 *
 *  Compared only against a RECENT row. After a long outage the newest stored rate can be months
 *  old, and a real drift over months can exceed 10% — checking against it would reject every
 *  night forever, wedging the table shut at exactly the moment it most needs to advance. */
const MAX_DAILY_MOVE = 0.1;
const MAX_COMPARABLE_AGE_DAYS = 4;

/** An absolute plausibility band per pair, because the relative check above has nothing to compare
 *  against on the FIRST row — the one every later day is validated from. Wide on purpose: it is
 *  here to catch a feed returning 0, 1, or a cents-per-rupee figure, not to second-guess the
 *  market. A pair with no band configured is accepted (nothing to check it against). */
const PLAUSIBLE_RANGES: Record<string, { min: number; max: number }> = {
  'USD:INR': { min: 40, max: 300 },
};

export const createFxService = (deps: { repo: FxRepository }) => {
  const { repo } = deps;

  /**
   * The stored rate for a pair, as of today.
   *
   * There is no fallback constant. A table with no row means the nightly refresh has never run,
   * and the honest answer to "what is this worth" is then a refusal — a wrong rate is billed
   * silently, a 422 is visible. The schedule's boot catch-up fills the table within seconds of a
   * server starting, so the window this covers is small.
   */
  const getRate = async (
    fromCurrency: string,
    toCurrency: string,
    onOrBefore = istDate(new Date()),
  ): Promise<FxRate> => {
    const from = fromCurrency.trim().toUpperCase();
    const to = toCurrency.trim().toUpperCase();

    if (from === to) {
      return {
        fromCurrency: from,
        toCurrency: to,
        rate: 1,
        asOf: onOrBefore,
        source: 'identity',
        isStale: false,
      };
    }

    // Stored as USD→INR; the other direction is its reciprocal.
    const inverted = from === FX_TO_CURRENCY && to === FX_FROM_CURRENCY;
    const row = await repo.findRate(
      inverted ? FX_FROM_CURRENCY : from,
      inverted ? FX_TO_CURRENCY : to,
      onOrBefore,
    );

    if (row) {
      const stored = Number(row.rate);
      return {
        fromCurrency: from,
        toCurrency: to,
        // The stored direction is published as stored. The inverted one is a division, which in
        // floating point runs to ~17 significant digits — precision we do not have, for a number
        // we know to 8. Rounding it to the column's own scale stops the API claiming more than it
        // knows; the residue is 1 part in 100 million, far below anything a screen can show.
        rate: inverted ? roundTo(1 / stored, RATE_DECIMALS) : stored,
        asOf: row.asOf,
        source: row.source,
        isStale: daysBetween(row.asOf, onOrBefore) > FX_RATE_STALE_AFTER_DAYS,
      };
    }

    throw createError(422, `No FX rate stored for ${from} -> ${to}`, {
      code: 'FX_RATE_MISSING',
    });
  };

  /**
   * The rate to BILL on — the same lookup, with staleness made fatal.
   *
   * A screen may show a rate from last Friday and say so; an invoice may not. `findRate` has no
   * lower bound (it returns the newest row however old), so without this a stopped refresh would
   * go on charging at a months-old rate with nothing but a log line to show for it — which is the
   * failure this whole change exists to remove, just with a fetched constant instead of a
   * committed one.
   */
  const getRateForCharge = async (
    fromCurrency: string,
    toCurrency: string,
  ): Promise<FxRate> => {
    const rate = await getRate(fromCurrency, toCurrency);
    if (rate.isStale) {
      throw createError(
        422,
        `The ${rate.fromCurrency} -> ${rate.toCurrency} rate is from ${rate.asOf} and is too old to bill on`,
        { code: 'FX_RATE_STALE', details: { asOf: rate.asOf } },
      );
    }
    return rate;
  };

  /** Every rate a client needs to render prices: the supported pairs, both directions. */
  const listRates = async (): Promise<FxRate[]> => {
    const today = istDate(new Date());
    const pairs = CURRENCIES.flatMap((from) =>
      CURRENCIES.filter((to) => to !== from).map((to) => [from, to] as const),
    );
    // A pair with no stored row is OMITTED rather than failing the response: one unfetchable
    // currency must not cost a client the rates it could have rendered.
    const settled = await Promise.allSettled(
      pairs.map(([from, to]) => getRate(from, to, today)),
    );
    return settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  };

  /**
   * Fetch today's rate and store it — the nightly worker's one job.
   *
   * Returns what happened, so the worker can log it rather than guess: `stored` on a new day,
   * `already_stored` when the row exists (a second instance, or a retry), `unavailable` when the
   * provider gave us nothing usable, `rejected` when the number moved further in a day than a real
   * rate does.
   */
  const refreshRate = async (): Promise<
    'stored' | 'already_stored' | 'unavailable' | 'rejected'
  > => {
    const fetched = await fetchRate(FX_FROM_CURRENCY, FX_TO_CURRENCY);
    if (!fetched) {
      logger.warn(
        { from: FX_FROM_CURRENCY, to: FX_TO_CURRENCY },
        'fx rate unavailable from provider — keeping the last stored rate',
      );
      return 'unavailable';
    }

    const rate = Number(fetched.rate);
    const band = PLAUSIBLE_RANGES[`${FX_FROM_CURRENCY}:${FX_TO_CURRENCY}`];
    if (band && (rate < band.min || rate > band.max)) {
      logger.error(
        { rate: fetched.rate, asOf: fetched.asOf, band },
        'fx rate is outside the plausible band for this pair — refusing to store it',
      );
      return 'rejected';
    }

    const previous = await repo.findRate(FX_FROM_CURRENCY, FX_TO_CURRENCY, fetched.asOf);
    // Only a recent row is a fair comparison; see MAX_COMPARABLE_AGE_DAYS.
    if (previous && daysBetween(previous.asOf, fetched.asOf) <= MAX_COMPARABLE_AGE_DAYS) {
      const move = Math.abs(rate - Number(previous.rate)) / Number(previous.rate);
      if (move > MAX_DAILY_MOVE) {
        logger.error(
          {
            fetched: fetched.rate,
            previous: previous.rate,
            asOf: fetched.asOf,
            movePct: move * 100,
          },
          'fx rate moved further than a real rate does — refusing to store it',
        );
        return 'rejected';
      }
    }

    const { row, inserted } = await repo.saveRate(fetched);
    logger.info(
      {
        from: row.fromCurrency,
        to: row.toCurrency,
        rate: row.rate,
        asOf: row.asOf,
        source: row.source,
      },
      inserted ? 'fx rate stored' : 'fx rate already stored for this day',
    );
    return inserted ? 'stored' : 'already_stored';
  };

  return { getRate, getRateForCharge, listRates, refreshRate };
};

export type FxService = ReturnType<typeof createFxService>;
