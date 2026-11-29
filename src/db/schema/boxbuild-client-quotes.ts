import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
// Type-only: the Zod schema is the one definition of what a client quote document holds, and a
// second copy of the type here would be a second thing to keep in step with it.
import type {
  AnyClientQuoteDocument,
  StoredClientQuoteFeedback,
} from '../../features/boxbuild/boxbuild.clientQuote.schema.js';
import {
  BOX_BUILD_CLIENT_QUOTE_STAGES,
  type BoxBuildClientQuoteEventKind,
  type BoxBuildClientQuoteStage,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

const STAGE_LIST = sql.raw(
  BOX_BUILD_CLIENT_QUOTE_STAGES.map((stage) => `'${stage}'`).join(', '),
);

/**
 * Box build CLIENT QUOTES — the "For Customer" table a vendor imports from its costing workbook
 * and publishes to the customer: one per (project, vendor org), held as two copies, as the
 * assembly SOP is.
 *
 * `data` is the vendor's working copy, saved whole and read only by that vendor org; `stage` says
 * whether its current revision has been approved. `published_*` is the copy the customer reads —
 * the only part of the row a customer read touches. Publishing copies an approved working copy
 * across; withdrawing clears it; a save never touches it, so the customer keeps reading what was
 * published while the vendor works on the next revision.
 *
 * `customer_feedback_*` is the customer's side: their feedback on the published copy, a remark per
 * row, which the vendor reads. It outlives a withdraw and a re-dated publish — it says which
 * revision it was written against — and goes with the row on a delete. Publishing a NEW revision
 * moves it onto the publication it was written on (`boxbuild_client_quote_publications`) and
 * clears it here, all but the version, which keeps counting.
 */
export const boxbuildClientQuotes = pgTable(
  'boxbuild_client_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The customer's box build project. Cascades: the quote has no meaning without it.
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    // The VENDOR org whose quote this is — the tenant every vendor read is scoped by.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    title: text('title').notNull(),
    stage: text('stage').$type<BoxBuildClientQuoteStage>().notNull().default('draft'),
    // Counts saves: every save of the working copy is a new revision, and the optimistic
    // concurrency token approve, publish and the next save present.
    revision: integer('revision').notNull().default(1),
    data: jsonb('data').$type<AnyClientQuoteDocument>().notNull(),

    // The approval of the current revision. Set by an approve, cleared by the next save.
    approvedRevision: integer('approved_revision'),
    approvedByMembershipId: uuid('approved_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    approvedAt: timestamp('approved_at', { withTimezone: true }),

    // The published copy. All four are set together by a publish and cleared together by a
    // withdraw. The title is copied too: a rename after publishing is an unpublished change, and
    // the customer must not see it before it is published.
    publishedData: jsonb('published_data').$type<AnyClientQuoteDocument>(),
    publishedTitle: text('published_title'),
    publishedRevision: integer('published_revision'),
    // Set null on delete, as every member reference here: a departed member must not take the
    // record with them.
    publishedByMembershipId: uuid('published_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    publishedAt: timestamp('published_at', { withTimezone: true }),

    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // When the working copy was last saved; approving, publishing and withdrawing leave it alone.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

    // The customer's feedback: the rows they remarked on, set by their save with the published
    // revision they were reading and when. The three are set together, so the feedback is whole
    // or absent (CHECK below).
    customerFeedback: jsonb('customer_feedback').$type<StoredClientQuoteFeedback>(),
    customerFeedbackRevision: integer('customer_feedback_revision'),
    // Counts the customer's saves: the optimistic concurrency token their next save presents.
    customerFeedbackVersion: integer('customer_feedback_version').notNull().default(0),
    customerFeedbackByMembershipId: uuid('customer_feedback_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    customerFeedbackAt: timestamp('customer_feedback_at', { withTimezone: true }),
  },
  (t) => [
    // One client quote per vendor per project. Also the index every read uses (project first).
    unique('uq_boxbuild_client_quotes_project_vendor').on(t.projectId, t.vendorOrgId),
    check('boxbuild_client_quotes_stage_valid', sql`${t.stage} IN (${STAGE_LIST})`),
    check('boxbuild_client_quotes_revision_positive', sql`${t.revision} >= 1`),
    // A quote can only have been approved or published at a revision it has already reached.
    check(
      'boxbuild_client_quotes_approved_revision_range',
      sql`${t.approvedRevision} IS NULL OR ${t.approvedRevision} BETWEEN 1 AND ${t.revision}`,
    ),
    check(
      'boxbuild_client_quotes_published_revision_range',
      sql`${t.publishedRevision} IS NULL OR ${t.publishedRevision} BETWEEN 1 AND ${t.revision}`,
    ),
    // Approved exactly while an approval is recorded, so the stage and the approval columns can
    // never tell two stories.
    check(
      'boxbuild_client_quotes_approved_complete',
      sql`(${t.stage} = 'approved') = (${t.approvedRevision} IS NOT NULL) AND (${t.approvedRevision} IS NULL) = (${t.approvedAt} IS NULL)`,
    ),
    // Published whole or not at all, so a customer read can never meet half a published copy.
    check(
      'boxbuild_client_quotes_published_complete',
      sql`(${t.publishedData} IS NULL) = (${t.publishedRevision} IS NULL) AND (${t.publishedData} IS NULL) = (${t.publishedAt} IS NULL) AND (${t.publishedData} IS NULL) = (${t.publishedTitle} IS NULL)`,
    ),
    // The customer's feedback is whole or absent: its rows, the revision they speak of and when.
    check(
      'boxbuild_client_quotes_feedback_complete',
      sql`(${t.customerFeedback} IS NULL) = (${t.customerFeedbackRevision} IS NULL) AND (${t.customerFeedback} IS NULL) = (${t.customerFeedbackAt} IS NULL)`,
    ),
  ],
);

/**
 * boxbuild_client_quote_events — the append-only history of the quotes above, written in the same
 * transaction as each change (the house pattern; there is no `audit_log` table).
 *
 * `quote_id` is deliberately NOT a foreign key: a `deleted` event describes a quote that no longer
 * exists, and a cascade would erase the very row recording that it went — the reason
 * `boxbuild_assembly_sop_events.sop_id` is not one either. The vendor org is kept beside it so the
 * history of a deleted quote is still its tenant's. The project FK does cascade: a deleted project
 * takes its quote history with it.
 */
export const boxbuildClientQuoteEvents = pgTable(
  'boxbuild_client_quote_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quoteId: uuid('quote_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').$type<BoxBuildClientQuoteEventKind>().notNull(),
    // The quote's revision when the event happened (after it, for a save); for the customer's
    // feedback, the published revision it was written against.
    revision: integer('revision').notNull(),
    // What the event needs to be read later: `created` on a first save, the revision a publish
    // replaced or a withdraw took back, the title a delete removed, the version and row count of
    // a feedback save. Never the document or the feedback itself.
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One quote's timeline, oldest first.
    index('idx_boxbuild_client_quote_events_quote').on(t.quoteId, t.createdAt),
    index('idx_boxbuild_client_quote_events_project').on(t.projectId, t.vendorOrgId),
  ],
);

/**
 * boxbuild_client_quote_publications — every copy of a quote the customer has been shown, one row
 * per publish of a new revision, numbered 1..n per quote as the customer counts them
 * (`revision_no`), beside the internal revision it copied (`source_revision`).
 *
 * The LIVE publication is the newest row neither superseded nor withdrawn; it exists exactly while
 * the quote's `published_*` columns are set, and holds the same copy. Publishing a new revision
 * supersedes it and takes the customer's feedback on it along (`feedback_*`, as it stood then), so
 * an earlier revision can be read back with what was said about it. Re-publishing the live
 * revision only re-dates it; withdrawing stamps it.
 *
 * `quote_id` is not a foreign key, as the events' is not: the history outlives a deleted quote
 * (which can only be deleted once withdrawn). The project FK cascades, as everywhere here.
 */
export const boxbuildClientQuotePublications = pgTable(
  'boxbuild_client_quote_publications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quoteId: uuid('quote_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    revisionNo: integer('revision_no').notNull(),
    sourceRevision: integer('source_revision').notNull(),
    title: text('title').notNull(),
    data: jsonb('data').$type<AnyClientQuoteDocument>().notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    publishedByMembershipId: uuid('published_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    // The customer's feedback as it stood when this revision was superseded; null on the live
    // one, whose feedback is the quote's own.
    feedback: jsonb('feedback').$type<StoredClientQuoteFeedback>(),
    feedbackVersion: integer('feedback_version'),
    feedbackRevision: integer('feedback_revision'),
    feedbackAt: timestamp('feedback_at', { withTimezone: true }),
    feedbackByMembershipId: uuid('feedback_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_boxbuild_client_quote_publications_revision').on(t.quoteId, t.revisionNo),
    // One quote's history, newest first.
    index('idx_boxbuild_client_quote_publications_quote').on(
      t.quoteId,
      t.revisionNo.desc(),
    ),
  ],
);

export type BoxBuildClientQuoteRow = typeof boxbuildClientQuotes.$inferSelect;
export type NewBoxBuildClientQuote = typeof boxbuildClientQuotes.$inferInsert;
export type BoxBuildClientQuoteEventRow = typeof boxbuildClientQuoteEvents.$inferSelect;
export type NewBoxBuildClientQuoteEvent = typeof boxbuildClientQuoteEvents.$inferInsert;
export type BoxBuildClientQuotePublicationRow =
  typeof boxbuildClientQuotePublications.$inferSelect;
export type NewBoxBuildClientQuotePublication =
  typeof boxbuildClientQuotePublications.$inferInsert;
