import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DEFAULT_BOX_BUILD_CHANGE_REQUEST_STATUS,
  DEFAULT_BOX_BUILD_REQUIREMENT_RESPONSE_KIND,
  DEFAULT_BOX_BUILD_SECTION_REVIEW_STATUS,
  MAX_BOX_BUILD_BOARDS,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';
import { rfqRecipients } from './rfq.js';

/**
 * Its own file rather than more of projects.ts: that file is the project supertype and
 * the one detail row per project kind, and this is neither — it is a child table of
 * `boxbuild_projects` with a lifecycle of its own. chat.ts and documents.ts sit outside
 * projects.ts for the same reason, and box build will grow siblings here (review notes,
 * the generated quote) that have nothing to say about a project row.
 *
 * boxbuild_sections — one saved requirement gathering form, for one section of one
 * project, optionally for one board.
 *
 * A child table rather than eight more jsonb columns on `boxbuild_projects` — the shape
 * the fab and assembly wizards use — because these sections behave nothing like a wizard's
 * groups. They are saved independently, reviewed independently, and each needs its own
 * status, version and timestamps. Decisively: three of the eight repeat PER BOARD, so the
 * number of rows a project needs is not known at schema-design time. Columns cannot model
 * a count that only `boards_count` knows.
 */
export const boxbuildSections = pgTable(
  'boxbuild_sections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    // Denormalised from the parent so every read is scoped by org without a join. The
    // composite FK below is what keeps the copy honest — it can only ever hold the org
    // that actually owns the project.
    orgId: uuid('org_id').notNull(),
    // One of the eight keys in boxbuild-sections/index.ts. Text + Zod, not a pgEnum, for
    // the reason `fab_projects.base_material` and `documents.kind` are: a ninth section
    // must not need a migration.
    section: text('section').notNull(),
    /**
     * Which board this section describes: 1..boards_count for a per-board section, NULL
     * for one that describes the finished product.
     *
     * NULL states "this section is not about a board", which a 0 sentinel would not — 0
     * would be a board index that simply never exists, and every reader would have to
     * know that. The cost is paid below: because Postgres never considers two NULLs equal
     * for uniqueness, one plain unique constraint could not cap the project-level rows,
     * so the rule is split across two partial indexes instead.
     */
    boardIndex: integer('board_index'),
    // The "By Elecbits / By Customer" toggle, lifted out of `data` because it is a flat,
    // filterable fact — "show me every stage this customer is handling themselves" is a
    // query, not a scan of jsonb.
    handledBy: text('handled_by').notNull(),
    // The section payload, validated against that section's Zod schema on write. Variant
    // by nature — Component Sourcing alone has two mutually exclusive field families —
    // so a jsonb group rather than a hundred sparse columns.
    data: jsonb('data').notNull(),
    status: text('status').notNull().default('draft'),
    // Bumped on every overwrite. The customer edits a section repeatedly before
    // submitting, and a reviewer needs to know the form moved under them. After submission
    // this row is the ORIGINAL spec and is frozen: a change a vendor asked for is saved as
    // that vendor's own copy in `boxbuild_section_vendor_specs`, at a higher version.
    version: integer('version').notNull().default(1),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite against `uq_boxbuild_projects_id_org`, the pattern every detail table
    // here uses: matching the project TOGETHER with its org is what makes the
    // denormalised `org_id` above unfalsifiable, rather than merely checked in a service.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_sections_project_fk',
    }).onDelete('cascade'),
    // Two PARTIAL unique indexes, not one plain unique across the three columns. A plain
    // one would enforce nothing at all for the project-level rows: their `board_index` is
    // NULL, and two NULLs never collide, so `enclosure` could be inserted a hundred times.
    // Splitting the rule by scope gives each upsert a real conflict target to name.
    //
    // (`NULLS NOT DISTINCT` on a single constraint would also work and this server is
    // Postgres 18 — but it would hide the fact that these are two different rules, and
    // the upsert would still have to name the right one.)
    uniqueIndex('uq_boxbuild_sections_project_section_board')
      .on(t.projectId, t.section, t.boardIndex)
      .where(sql`${t.boardIndex} IS NOT NULL`),
    uniqueIndex('uq_boxbuild_sections_project_section')
      .on(t.projectId, t.section)
      .where(sql`${t.boardIndex} IS NULL`),
    // The backstop, not the rule. The real bound is `<= boards_count`, which lives on the
    // parent row and so cannot be reached from a row-level CHECK; the service enforces
    // that and reports the project's actual count. This only keeps an obviously bogus
    // index — 0, -1, 900 — out of the table whatever path wrote it.
    check(
      'boxbuild_sections_board_index_range',
      sql`${t.boardIndex} IS NULL OR ${t.boardIndex} BETWEEN 1 AND ${sql.raw(String(MAX_BOX_BUILD_BOARDS))}`,
    ),
    index('idx_boxbuild_sections_org').on(t.orgId),
    // The two reads there are: every section of a project (the form's own GET), and one
    // section across its boards. Leading with `project_id` serves both.
    index('idx_boxbuild_sections_project_section').on(t.projectId, t.section),
  ],
);

/**
 * boxbuild_section_vendor_specs — one VENDOR's own copy of one section, saved when the customer
 * changes that section in answer to this vendor's request.
 *
 * `boxbuild_sections` holds the ORIGINAL spec the customer submitted and never moves after
 * submission. A vendor with no row here reads the original; a vendor with a row reads this. That
 * "no row means same as the original" rule is deliberate: nothing is copied at submit, a vendor
 * added late needs no backfill, and a row exists only where a vendor's spec really differs.
 *
 * The point of the split is isolation. One vendor asking for a change reopens ITS copy only, so
 * another vendor's approval and forwarded quote — priced against a spec that did not change for
 * them — stay valid. The cost is that specs are allowed to drift apart per vendor; the spec of
 * record is whichever vendor's version the customer ends up accepting.
 *
 * `version` starts one above the original's and rises by one per save, so it is a single sequence
 * per vendor and can be compared directly with `boxbuild_section_reviews.reviewed_version`.
 */
export const boxbuildSectionVendorSpecs = pgTable(
  'boxbuild_section_vendor_specs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The section this copy changes. Cascades: a firmware section dropped when its board is
    // deselected takes its vendor copies with it.
    sectionId: uuid('section_id')
      .notNull()
      .references(() => boxbuildSections.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    // The CUSTOMER org, denormalised for scoped reads and kept honest by the composite FK below.
    orgId: uuid('org_id').notNull(),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // Same meaning as on the section: lifted out of `data` so it stays a flat, filterable fact.
    handledBy: text('handled_by').notNull(),
    data: jsonb('data').notNull(),
    version: integer('version').notNull(),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_section_vendor_specs_project_fk',
    }).onDelete('cascade'),
    // A copy only makes sense for a vendor that holds the project's RFQ — the same rule the
    // review rows live under, enforced here so a copy can never outlive or precede the share.
    foreignKey({
      columns: [t.projectId, t.vendorOrgId],
      foreignColumns: [rfqRecipients.projectId, rfqRecipients.vendorOrgId],
      name: 'boxbuild_section_vendor_specs_recipient_fk',
    }).onDelete('cascade'),
    // One copy per vendor per section — the upsert's conflict target.
    unique('uq_boxbuild_section_vendor_specs_vendor_section').on(
      t.vendorOrgId,
      t.sectionId,
    ),
    // The customer's project-wide read: every vendor's copies of one project.
    index('idx_boxbuild_section_vendor_specs_project').on(t.projectId, t.vendorOrgId),
  ],
);

/**
 * boxbuild_section_reviews — one VENDOR's verdict on one saved requirement section.
 *
 * A box build RFQ is shared with several vendors at once (Elecbits is seeded as one of them
 * on submit), and each reviews the same requirement set independently: Elecbits may approve
 * `enclosure` while another vendor asks for changes on it. So the verdict is a row PER
 * (vendor, section), not a column on `boxbuild_sections` — that column could only ever hold
 * one opinion, and whichever vendor wrote last would erase the others.
 *
 * The section PAYLOAD is not copied per vendor up front. There is one original requirement
 * set, and a review row is a lens over it. A vendor gets its own copy
 * (`boxbuild_section_vendor_specs`) only when the customer changes the spec in answer to that
 * vendor's request, so one vendor's change request never rewrites what another vendor approved
 * and priced. `reviewed_version` records which version of the vendor's effective spec each
 * verdict was given against.
 */
export const boxbuildSectionReviews = pgTable(
  'boxbuild_section_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    // The reviewed section. Cascades: a firmware section dropped when its board is
    // deselected leaves no verdict behind to point at a row that is gone.
    sectionId: uuid('section_id')
      .notNull()
      .references(() => boxbuildSections.id, { onDelete: 'cascade' }),

    projectId: uuid('project_id').notNull(),
    // The CUSTOMER org (the project's owner), denormalised so a customer-side read is
    // scoped without joining the section; kept honest by the composite FK below.
    orgId: uuid('org_id').notNull(),
    // The reviewing VENDOR org. Same direction convention as `rfq_recipients`: which column
    // an org sits in says whether it is the sender or the recipient.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    status: text('status').notNull().default(DEFAULT_BOX_BUILD_SECTION_REVIEW_STATUS),
    // Why the section was REJECTED, in the reviewer's words. Separate from the change
    // requests below because a rejection is terminal for the round — it is not a to-do the
    // customer can tick off, so it does not belong in a list of them.
    rejectionNote: text('rejection_note'),

    reviewedByMembershipId: uuid('reviewed_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // When the status last moved. Distinct from `updated_at`, which any write touches.
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    // The version of this vendor's EFFECTIVE spec (its own copy, else the original) the verdict
    // was given against. A verdict whose value differs from the current effective version is
    // out of date. Null only on a row written before versioning existed and not yet backfilled.
    reviewedVersion: integer('reviewed_version'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Same composite trick the sections table uses: matching the project TOGETHER with its
    // org is what makes the denormalised `org_id` unfalsifiable rather than merely checked.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_section_reviews_project_fk',
    }).onDelete('cascade'),
    // And the other half of the row's right to exist: this vendor must actually hold the
    // project's RFQ. Enforcing it here rather than only in the service means a verdict can
    // never outlive — or precede — the share that authorised it.
    foreignKey({
      columns: [t.projectId, t.vendorOrgId],
      foreignColumns: [rfqRecipients.projectId, rfqRecipients.vendorOrgId],
      name: 'boxbuild_section_reviews_recipient_fk',
    }).onDelete('cascade'),
    // One verdict per vendor per section — the upsert's conflict target when a review is
    // seeded lazily on first read.
    unique('uq_boxbuild_section_reviews_vendor_section').on(t.vendorOrgId, t.sectionId),
    // The vendor's review screen: every verdict this vendor holds on this project.
    index('idx_boxbuild_section_reviews_project_vendor').on(t.projectId, t.vendorOrgId),
    // The customer's per-vendor lens, and the "which vendors want changes here" read.
    index('idx_boxbuild_section_reviews_section').on(t.sectionId),
  ],
);

/**
 * boxbuild_section_change_requests — the individual changes ONE vendor has asked for on one
 * section.
 *
 * A list rather than a single note on the review row: a reviewer reading an enclosure spec
 * typically has several separate asks, the customer addresses them one at a time, and the
 * vendor closes each one as it is satisfied. A single text field could not carry that state,
 * and "which asks are still open" is what gates approving the section.
 */
export const boxbuildSectionChangeRequests = pgTable(
  'boxbuild_section_change_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    reviewId: uuid('review_id')
      .notNull()
      .references(() => boxbuildSectionReviews.id, { onDelete: 'cascade' }),

    note: text('note').notNull(),
    status: text('status').notNull().default(DEFAULT_BOX_BUILD_CHANGE_REQUEST_STATUS),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Always read as "this review's requests, oldest first" — the order they were asked in
    // is the order the customer works through them.
    index('idx_boxbuild_section_change_requests_review').on(t.reviewId, t.createdAt),
  ],
);

/**
 * boxbuild_requirement_queries — one question Elecbits raised about a customer's requirements,
 * or one note the customer left against a checklist file slot instead of the file.
 *
 * Its own table rather than more of `boxbuild_section_change_requests`, which it resembles: a
 * change request hangs off ONE vendor's review of ONE saved section, so it needs an RFQ recipient
 * row and a saved section before it can exist — neither of which a draft has. These are raised
 * while the customer is still filling the form in (Elecbits does not hold the RFQ until submit,
 * deliberately), may be about a section nobody has saved yet, and carry the customer's answer —
 * text and files — which a change request has no column for.
 *
 * Both kinds share the table because both are "something said about the requirements that
 * Elecbits reviews", read on one screen in one order; `kind` decides who may write which field.
 */
export const boxbuildRequirementQueries = pgTable(
  'boxbuild_requirement_queries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    // The CUSTOMER org (the project's owner), denormalised so the customer's reads are scoped
    // without a join, and kept honest by the composite FK below.
    orgId: uuid('org_id').notNull(),
    // BOX_BUILD_REQUIREMENT_QUERY_KINDS. Text + Zod, as every status-like column here.
    kind: text('kind').notNull(),
    // The question itself, or — for a slot note — the label of the slot it is about.
    title: text('title').notNull(),
    detail: text('detail'),
    // A display group ("PCB", "e-BOM", "Mechanical"). Free text: the groups are Elecbits'
    // working vocabulary, not a set the server has any rule about.
    category: text('category'),
    // Which stage (and board) the query is about. No FK to `boxbuild_sections`: a question is
    // routinely about a section the customer has not saved yet.
    section: text('section'),
    boardIndex: integer('board_index'),
    // Slot notes only: the checklist slot key the note stands in for.
    slotKey: text('slot_key'),
    // Questions only: the whitelisted section file path an answer's files are copied into
    // (boxbuild-sections/section-file-paths.ts), so a missing file answered here lands where
    // the form would have put it.
    targetPath: text('target_path'),
    responseKind: text('response_kind')
      .notNull()
      .default(DEFAULT_BOX_BUILD_REQUIREMENT_RESPONSE_KIND),
    // A blocking question that is still open refuses the requirement submit.
    isBlocking: boolean('is_blocking').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    // Reference files Elecbits points the customer at — the customer's OWN documents, as file
    // references. jsonb rather than a join table for the reason section payloads are: they are
    // read and written whole, with the row.
    attachments: jsonb('attachments')
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('open'),
    // The customer's latest answer. Replaced, not appended to, on a re-answer; the event table
    // below keeps what was said before.
    answerText: text('answer_text'),
    answerFiles: jsonb('answer_files')
      .notNull()
      .default(sql`'[]'::jsonb`),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    answeredByMembershipId: uuid('answered_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // Elecbits' note when it resolves or reopens — "TG 170 confirmed", "the drill file is
    // missing the NPTH layer".
    reviewNote: text('review_note'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedByMembershipId: uuid('resolved_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // The org that raised it — Elecbits for a question, the customer for a slot note. Kept
    // beside the membership because a removed member must not erase which company asked.
    createdByOrgId: uuid('created_by_org_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // The composite FK every box build child table uses: matching the project TOGETHER with
    // its org is what makes the denormalised `org_id` unfalsifiable.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_requirement_queries_project_fk',
    }).onDelete('cascade'),
    // One note per slot. `coalesce(board_index, 0)` folds the project-level slots (NULL board)
    // into the key: two NULLs never collide in a unique index, so without it a project-level
    // slot could collect any number of notes. Partial, because questions repeat freely.
    uniqueIndex('uq_boxbuild_requirement_queries_slot_note')
      .on(t.projectId, t.section, sql`coalesce(${t.boardIndex}, 0)`, t.slotKey)
      .where(sql`${t.kind} = 'slot_note'`),
    // The index above can only cap what it can see: a slot note with no section or slot key
    // would slip past it as NULLs, so the shape is required here.
    check(
      'boxbuild_requirement_queries_slot_note_address',
      sql`${t.kind} <> 'slot_note' OR (${t.section} IS NOT NULL AND ${t.slotKey} IS NOT NULL)`,
    ),
    // The same backstop `boxbuild_sections` carries; the real bound is the project's own
    // `boards_count`, which the service checks.
    check(
      'boxbuild_requirement_queries_board_index_range',
      sql`${t.boardIndex} IS NULL OR ${t.boardIndex} BETWEEN 1 AND ${sql.raw(String(MAX_BOX_BUILD_BOARDS))}`,
    ),
    // Every read is "this project's queries, in display order"; the submit gate's "open
    // blocking questions of this project" is served by the same leading column.
    index('idx_boxbuild_requirement_queries_project').on(
      t.projectId,
      t.kind,
      t.sortOrder,
    ),
    index('idx_boxbuild_requirement_queries_org').on(t.orgId),
  ],
);

/**
 * boxbuild_requirement_query_events — the append-only history of the queries above.
 *
 * There is no `audit_log` table in this repo (dropped in migration 0002); the house pattern is a
 * per-domain events table written in the same transaction as the change, as `shipment_events`
 * and `iqc_audit_logs` are. A query's row only holds its latest answer and status, and "what did
 * the customer say before Elecbits reopened it" is exactly what someone will ask.
 *
 * `query_id` is deliberately NOT a foreign key: `deleted` and `note_removed` describe a row that
 * no longer exists, and a cascade would erase the very history recording that it went. The
 * project FK does cascade — a deleted project takes its whole conversation with it.
 */
export const boxbuildRequirementQueryEvents = pgTable(
  'boxbuild_requirement_query_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queryId: uuid('query_id').notNull(),
    projectId: uuid('project_id').notNull(),
    // The CUSTOMER org, as on the query row.
    orgId: uuid('org_id').notNull(),
    // BOX_BUILD_REQUIREMENT_QUERY_EVENT_TYPES.
    eventType: text('event_type').notNull(),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    // Which company acted — the customer or Elecbits — surviving the member's removal.
    actorOrgId: uuid('actor_org_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    // What changed: the fields an edit touched, the answer's text and files, a review note.
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_requirement_query_events_project_fk',
    }).onDelete('cascade'),
    // One query's timeline, oldest first.
    index('idx_boxbuild_requirement_query_events_query').on(t.queryId, t.createdAt),
    index('idx_boxbuild_requirement_query_events_project').on(t.projectId, t.createdAt),
  ],
);
