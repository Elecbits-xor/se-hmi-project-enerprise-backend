import { date, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './identity.js';
import { ncrs } from './ncr.js';

export const capas = pgTable(
  'capas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    capaNumber: text('capa_number').notNull(),
    ncrId: uuid('ncr_id').references(() => ncrs.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    rootCause: text('root_cause'),
    immediateCorrection: text('immediate_correction'),
    actionPlan: text('action_plan'),
    verificationPlan: text('verification_plan'),
    status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'closed'
    ownerName: text('owner_name'),
    targetDate: date('target_date'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedByName: text('closed_by_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_capas_org_number').on(t.orgId, t.capaNumber),
    index('idx_capas_org_status').on(t.orgId, t.status),
    index('idx_capas_ncr_id').on(t.ncrId),
  ],
);

export type CapaRow = typeof capas.$inferSelect;
export type NewCapaRow = typeof capas.$inferInsert;
