import { and, desc, eq, lte } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { fxRates, type FxRateRow } from '../../db/schema/index.js';

/**
 * Data access for stored exchange rates.
 *
 * Reads only ever ask one question — "the newest rate for this pair, as of this day or before" —
 * because reference rates are published on working days and a Sunday has no row of its own. The
 * write is deliberately a no-op on conflict: the nightly job may run twice (two instances, or a
 * retry after a network failure) and the second run must change nothing.
 */
export const createFxRepository = (db: DbClient) => ({
  /** The rate to use for a date: the most recent row at or before it, or undefined if we have
   *  never stored one for this pair. */
  findRate: async (
    fromCurrency: string,
    toCurrency: string,
    onOrBefore: string,
  ): Promise<FxRateRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fxRates)
      .where(
        and(
          eq(fxRates.fromCurrency, fromCurrency),
          eq(fxRates.toCurrency, toCurrency),
          lte(fxRates.asOf, onOrBefore),
        ),
      )
      .orderBy(desc(fxRates.asOf))
      .limit(1);

    return rows[0];
  },

  /**
   * Store one day's rate. Returns the row that ended up stored — the new one, or the one that was
   * already there — so the caller can log what actually happened rather than assuming.
   */
  saveRate: async (input: {
    fromCurrency: string;
    toCurrency: string;
    rate: string;
    asOf: string;
    source: string;
    raw?: unknown;
  }): Promise<{ row: FxRateRow; inserted: boolean }> => {
    const [inserted] = await db.orm
      .insert(fxRates)
      .values({
        fromCurrency: input.fromCurrency,
        toCurrency: input.toCurrency,
        rate: input.rate,
        asOf: input.asOf,
        source: input.source,
        raw: input.raw ?? null,
      })
      // The unique (from, to, as_of) is what makes the nightly fetch safe to run twice.
      .onConflictDoNothing()
      .returning();

    if (inserted) return { row: inserted, inserted: true };

    const [existing] = await db.orm
      .select()
      .from(fxRates)
      .where(
        and(
          eq(fxRates.fromCurrency, input.fromCurrency),
          eq(fxRates.toCurrency, input.toCurrency),
          eq(fxRates.asOf, input.asOf),
        ),
      )
      .limit(1);

    // The row can only be missing if someone deleted it between the two statements, which is not
    // a state worth modelling — but the type has to be honest about it.
    if (!existing) throw new Error('fx rate vanished between insert and read');
    return { row: existing, inserted: false };
  },
});

export type FxRepository = ReturnType<typeof createFxRepository>;
