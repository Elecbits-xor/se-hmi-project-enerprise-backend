import { bigint, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { numberSequenceKind } from './enums.js';

/**
 * number_sequences — atomic, gap-free counters for the customer-facing document numbers
 * (order, proforma/PI, tax invoice, receipt, credit note). GLOBAL (not org-scoped): the
 * platform is the sole seller and issues all documents, so the series are seller-wide.
 * One row per (kind, series); a document allocates its number by bumping `next_value`
 * under a row lock in the SAME transaction that inserts it, so numbers are unique and
 * sequential even under concurrency. See docs/12 §9.
 */
export const numberSequences = pgTable(
  'number_sequences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: numberSequenceKind('kind').notNull(),
    series: text('series').notNull(), // e.g. financial year "2025-26"
    // Last value assigned; allocation bumps then returns it, so numbers are 1, 2, 3, …
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    prefix: text('prefix'), // e.g. "INV/2025-26/"
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_number_sequences').on(t.kind, t.series)],
);

export type NumberSequenceRow = typeof numberSequences.$inferSelect;
