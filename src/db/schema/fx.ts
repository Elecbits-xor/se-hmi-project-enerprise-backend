import {
  char,
  date,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * fx_rates — one stored exchange rate per currency pair per business day.
 *
 * Replaces a committed rate constant, which went stale the day it was written.
 * A nightly worker fetches the day's rate and writes one row; everything that needs to convert
 * READS THIS TABLE and never calls a provider itself, so a screen render cannot depend on a
 * third party being up, and two conversions of the same amount on the same day agree.
 *
 * **Rows are kept forever.** An order placed in March must still be explainable in September —
 * "billed at 89.42, the rate of 12 March" — and that answer only exists if the row survives.
 * The table is tiny: one row per pair per day.
 *
 * **Weekends and holidays produce no new row.** Reference rates are published on working days,
 * so the reader takes the newest row AT OR BEFORE the date it is asking about rather than
 * expecting one per calendar day.
 */
export const fxRates = pgTable(
  'fx_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // 1 unit of `from_currency` buys `rate` units of `to_currency` — so USD→INR with
    // rate 89.4 means $1 = ₹89.40. Both are stored, rather than an implied INR base, because
    // "which way round is this number" is exactly the question a stale comment gets wrong.
    fromCurrency: char('from_currency', { length: 3 }).notNull(),
    toCurrency: char('to_currency', { length: 3 }).notNull(),

    // `numeric`, never a float: this multiplies money. 8 decimal places is far more than any
    // published rate carries, and costs nothing.
    rate: numeric('rate', { precision: 18, scale: 8 }).notNull(),

    // The business day the rate BELONGS TO, as the publisher dated it — not the instant we fetched
    // it, and not our own calendar. For an ECB-derived feed that is a CET working day, which is
    // why a Saturday fetch files Friday's rate under Friday. (We fall back to the IST date only
    // when a provider dates nothing.) Filing by the rate's own day is what makes the unique
    // constraint below an effective idempotency key: a retry at 00:30 stores the same row.
    asOf: date('as_of').notNull(),

    // Which provider said so. A day that looks wrong later has to be traceable to its source,
    // and the source may change without the rows changing meaning.
    source: text('source').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),

    // The provider's response as received. Same reason `payment_events` keeps its payload: when
    // a stored number is disputed, the untouched original is the only evidence.
    raw: jsonb('raw'),
  },
  (t) => [
    // One rate per pair per day. A worker that runs twice — two instances, or a retry — inserts
    // nothing the second time, which is what makes the nightly job safe to run at-least-once.
    unique('uq_fx_rates_pair_day').on(t.fromCurrency, t.toCurrency, t.asOf),
    // The only read there is: "the newest rate for this pair at or before this date".
    index('idx_fx_rates_pair_as_of').on(t.fromCurrency, t.toCurrency, t.asOf),
  ],
);

export type FxRateRow = typeof fxRates.$inferSelect;
