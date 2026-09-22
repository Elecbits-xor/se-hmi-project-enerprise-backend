import {
  bigint,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { numberSequenceKind, orgCodeSequenceKind } from './enums.js';
import { organizations } from './identity.js';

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

/**
 * org_code_sequences — the per-org counters behind the codes an org writes on its OWN
 * geography: plants, warehouses, and every level of the storage tree beneath them
 * (PLT-001, WH-002, BIN-000412…). See docs/32 §2.1.
 *
 * Deliberately NOT rows in `number_sequences` above: that table is global because the
 * platform is the sole seller and issues all documents, so its series are seller-wide.
 * These are the opposite — every org numbers its own sites and shelves starting at 1, with
 * no relationship to anyone else's — and bolting an `org_id` onto the document series would
 * widen its key for every existing kind to serve things that are not documents.
 *
 * `(org_id, kind)` IS the primary key: one series per kind per org, so allocation is a
 * single upsert that both creates the series on first use and bumps it under a row lock.
 * The allocation runs inside the transaction that inserts the plant/warehouse, so a
 * rollback releases the code and the series stays gap-free — the same mechanics as
 * `inventory_part_number_sequences`.
 *
 * That table is not generalised into this one: it predates it, and a second counter for a
 * neighbouring purpose is cheaper than migrating live part numbers.
 */
export const orgCodeSequences = pgTable(
  'org_code_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: orgCodeSequenceKind('kind').notNull(),
    // Last value handed out; allocation bumps then returns it, so codes start at 1.
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    // Seeded from ORG_CODE_PREFIXES on first allocation and left alone afterwards: changing
    // it would make two facilities numbered under different prefixes look unrelated, and the
    // old prefix is already painted on a wall somewhere. Per-org so an org that wants its
    // own scheme ('ACME-PL-') can have one without a migration.
    prefix: text('prefix').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.kind] })],
);

export type OrgCodeSequenceRow = typeof orgCodeSequences.$inferSelect;
