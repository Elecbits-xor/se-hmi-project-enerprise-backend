import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { DEFAULT_PAYMENT_TERM } from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';

/**
 * cs_projects — a component-sourcing project created from a BOM.
 *
 * Flat, queryable fields are columns; the conditional/polymorphic groups
 * (certification, production, alternate) are stored as jsonb and validated by Zod
 * at the boundary (see component-sourcing.schema.ts). The BOM link lives on
 * `bom_files.project_id` (a project can have one or more BOM files).
 */
export const csProjects = pgTable(
  'cs_projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    name: text('name').notNull(),
    boardsCount: integer('boards_count').notNull(),
    description: text('description'),
    preferredPaymentTerms: smallint('preferred_payment_terms')
      .notNull()
      .default(DEFAULT_PAYMENT_TERM),
    certification: jsonb('certification').notNull(), // { required, type? }
    production: jsonb('production').notNull(), // { stage, ... }
    alternate: jsonb('alternate').notNull(), // { acceptable, suggestion? }
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_cs_projects_org').on(t.orgId),
    // Trigram GIN indexes for the projects-list substring search (name ILIKE
    // '%q%' OR description ILIKE '%q%'). A leading wildcard can't use a btree, so
    // trigram is what makes the search index-backed. Separate per column so the OR
    // can BitmapOr the two. Requires the pg_trgm extension (enabled in 0023).
    index('idx_cs_projects_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_cs_projects_description_trgm').using(
      'gin',
      sql`${t.description} gin_trgm_ops`,
    ),
  ],
);
