import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { DEFAULT_SUBMISSION_STATUS } from '../../shared/constants/constants.js';
import { portalType, submissionStatus } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * submissions — feedback a member sends the Elecbits team from inside the app.
 *
 * One kind only. It used to carry `kind` (consult or feedback) and a consult `category`; consults
 * were retired, so both went and every row is feedback. Anything beyond the message (the rating)
 * rides in `metadata`.
 *
 * `portal_type` is the face the member wrote from, read off the membership that answered the
 * request — never sent by the client. The admin console writes through the customer tree, so its
 * feedback reads as `customer`.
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
    // No default: every row states the face it was written from (migration 0194 labelled the rows
    // that predate the column, all of which came through the customer tree).
    portalType: portalType('portal_type').notNull(),
    message: text('message').notNull(), // the feedback body
    metadata: jsonb('metadata'), // extras beside the message (the rating)
    status: submissionStatus('status').notNull().default(DEFAULT_SUBMISSION_STATUS),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_submissions_org').on(t.orgId)],
);

export type SubmissionRow = typeof submissions.$inferSelect;
