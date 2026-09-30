import {
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './identity.js';
import { iqcTasks } from './iqc.js';
import { vendorReturnNotes } from './vendor-returns.js';

export const ncrs = pgTable(
  'ncrs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ncrNumber: text('ncr_number').notNull(),
    revisionNumber: integer('revision_number').notNull().default(0),
    materialKind: text('material_kind').notNull(), // 'component' | 'pcb' | 'solder_paste' | 'stencil' | 'other'
    mpn: text('mpn'),
    vendorName: text('vendor_name'),
    iqcTaskId: uuid('iqc_task_id').references(() => iqcTasks.id, {
      onDelete: 'set null',
    }),
    severity: text('severity').notNull(), // 'major' | 'minor'
    description: text('description').notNull(),
    dueDate: date('due_date'),
    disposition: text('disposition'), // 'return_to_vendor' | 'scrap' | 'use_as_is' | 'rework' | 'sorting'
    dispositionNotes: text('disposition_notes'),
    dispositionApprovedAt: timestamp('disposition_approved_at', { withTimezone: true }),
    dispositionApprovedByName: text('disposition_approved_by_name'),
    status: text('status').notNull().default('open'), // 'open' | 'disposition_approved' | 'closed'
    issuedByName: text('issued_by_name').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedByName: text('closed_by_name'),
    /**
     * The return note this report's material went back on. Null until one is issued.
     *
     * One column rather than a lines table on the note: the note's lines ARE the reports that
     * point at it, and a single value here is what stops one report being sent back on two
     * notes. RESTRICT so a note cannot be deleted out from under the reports it lists.
     */
    vendorReturnNoteId: uuid('vendor_return_note_id').references(
      () => vendorReturnNotes.id,
      {
        onDelete: 'restrict',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_ncrs_org_number').on(t.orgId, t.ncrNumber),
    index('idx_ncrs_org_status').on(t.orgId, t.status),
    index('idx_ncrs_org_material').on(t.orgId, t.materialKind),
    index('idx_ncrs_iqc_task').on(t.iqcTaskId),
    index('idx_ncrs_vendor_return_note').on(t.vendorReturnNoteId),
  ],
);

export type NcrRow = typeof ncrs.$inferSelect;
export type NewNcrRow = typeof ncrs.$inferInsert;
