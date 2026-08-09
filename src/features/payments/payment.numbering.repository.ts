import { sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { numberSequences } from '../../db/schema/index.js';
import type { NumberSequenceKind } from '../../shared/constants/constants.js';

/**
 * Document-number allocation (order / PI / invoice / receipt / credit note). The only
 * place that touches `number_sequences`. Build this with the TRANSACTION handle (`tx` is
 * a DbClient) so a number is allocated in the same transaction that inserts the document
 * — a rollback then releases the number, keeping the series gap-free.
 */
export const createNumberingRepository = (db: DbClient) => ({
  /**
   * Allocate the next number for a (kind, series) series — atomic, gap-free,
   * concurrency-safe. The upsert bumps `next_value` under a row lock, serializing
   * concurrent allocations for the same series. Returns the formatted number (prefix +
   * value zero-padded to 4, e.g. `INV/2025-26/0001`) and the raw value. See docs/12 §9.
   */
  allocate: async (input: {
    kind: NumberSequenceKind;
    series: string;
    prefix?: string;
  }): Promise<{ number: string; value: number }> => {
    const { kind, series, prefix } = input;
    const [row] = await db.orm
      .insert(numberSequences)
      .values({ kind, series, prefix, nextValue: 1 })
      .onConflictDoUpdate({
        target: [numberSequences.kind, numberSequences.series],
        // Keep the prefix set on first insert; just bump the counter.
        set: { nextValue: sql`${numberSequences.nextValue} + 1`, updatedAt: new Date() },
      })
      .returning({ value: numberSequences.nextValue, prefix: numberSequences.prefix });
    return {
      number: `${row.prefix ?? ''}${String(row.value).padStart(4, '0')}`,
      value: row.value,
    };
  },
});

export type NumberingRepository = ReturnType<typeof createNumberingRepository>;
