import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { DEFAULT_SUBMISSION_STATUS } from '../../shared/constants/constants.js';
import { submissionKind, submissionStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * submissions — a single polymorphic table for user-submitted messages of any kind. `kind`
 * discriminates (consult today, feedback later); the queryable facts (`kind`, `category`,
 * `status`) are columns, and anything kind-specific rides in `metadata` — so a new kind never
 * needs a schema change. The "consult" section ("Looking for something else?") writes a
 * `consult` row with the chosen `category` and the typed `message`.
 */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    kind: submissionKind('kind').notNull(), // consult | feedback
    // Consult: the chosen category slug (procurement, dfma, …). Null for kinds that don't
    // categorize. Plain text, not a DB enum — the set is per-kind and Zod-validated.
    category: text('category'),
    message: text('message').notNull(), // the typed query / feedback body
    metadata: jsonb('metadata'), // kind-specific extras (feedback rating, page context, …)
    status: submissionStatus('status').notNull().default(DEFAULT_SUBMISSION_STATUS),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_submissions_org').on(t.orgId),
    // The triage view lists an org's submissions by kind (all consults, all feedback).
    index('idx_submissions_org_kind').on(t.orgId, t.kind),
  ],
);

export type SubmissionRow = typeof submissions.$inferSelect;
