import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { MAX_BOX_BUILD_BOARDS } from '../../shared/constants/constants.js';
import { memberships } from './identity.js';
import { boxbuildProjects } from './projects.js';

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
    // submitting, and a reviewer needs to know the form moved under them.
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
