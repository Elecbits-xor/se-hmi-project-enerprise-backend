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
 * org_code_sequences — the per-org counters behind every code an org writes under its OWN name:
 * the geography it labels (plants, warehouses, and every level of the storage tree beneath them —
 * PLT-001, WH-002, BIN-000412…, see docs/32 §2.1) and the commercial documents it issues
 * (PO-2026-27-00023, PI-2026-27-00007).
 *
 * Deliberately NOT rows in `number_sequences` above: that table is global because the
 * platform is the sole seller and issues all documents, so its series are seller-wide.
 * These are the opposite — every org numbers its own sites and shelves starting at 1, with
 * no relationship to anyone else's — and bolting an `org_id` onto the document series would
 * widen its key for every existing kind to serve things that are not documents.
 *
 * `(org_id, kind, series)` IS the primary key: one counter per kind per org per series, so
 * allocation is a single upsert that both creates the counter on first use and bumps it under a
 * row lock. The allocation runs inside the transaction that inserts the plant/warehouse, the
 * agreement, or the material, so a rollback releases the code and the series stays gap-free.
 *
 * `series` is what makes a document number restart each April while a bin number never does. It
 * was added for `po` and `pi`; every kind that came before them stores `''` and keeps one counter
 * for ever, which is exactly the behaviour they had when the key was `(org_id, kind)`. See
 * FY_STAMPED_ORG_CODE_KINDS for which kinds are which, and `shared/helpers/document-series.ts`
 * for the one definition of the string itself.
 *
 * Material codes are one kind, split by series (`component`, `pcb`, `enclosure`) so a
 * component and a board each start at 1. Stock transactions are another kind, one series per
 * org. Both print the org's two-letter short code in the middle: `CPN-EL-000001`,
 * `STX-EL-000001`.
 */
export const orgCodeSequences = pgTable(
  'org_code_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: orgCodeSequenceKind('kind').notNull(),
    /**
     * The series this counter belongs to — the financial year `2026-27` for a PO or a PI, and
     * `''` for everything that does not restart (see NO_SERIES).
     *
     * Empty string rather than null, so the primary key needs no coalesce and two facilities
     * counters cannot end up as distinct rows because one stored null and the other ''.
     */
    series: text('series').notNull().default(''),
    // Last value handed out; allocation bumps then returns it, so codes start at 1.
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    // Seeded from ORG_CODE_PREFIXES on first allocation and left alone afterwards: changing
    // it would make two facilities numbered under different prefixes look unrelated, and the
    // old prefix is already painted on a wall somewhere. Per-org so an org that wants its
    // own scheme ('ACME-PL-') can have one without a migration.
    prefix: text('prefix').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.kind, t.series] })],
);

export type OrgCodeSequenceRow = typeof orgCodeSequences.$inferSelect;
