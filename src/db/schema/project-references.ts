import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships } from './identity.js';
import { projects } from './projects.js';

/**
 * "This project of mine relates to that one" — a customer's private note that two of their own
 * projects belong together (docs/43). A box build, say, and the long-lead parts they bought
 * separately.
 *
 * **A bookmark, not a copy.** No data crosses, nothing is priced, and nothing is forwarded. That
 * is what keeps it clear of `project_links`, which holds the Elecbits auto-copy and sits on the
 * live quote-mirroring path. The two tables look superficially similar and mean entirely
 * different things; they are kept apart so a future reader cannot mistake one for the other.
 *
 * Both ends belong to the SAME org. There is no cross-org reference, no RFQ end, and no
 * automation — see docs/43 §1 for what was considered and dropped.
 *
 * Its own file rather than joining `project_links` in `projects.ts`: a separate feature, a
 * separate table, and `projects.ts` is long enough that one more unrelated table would not help
 * anyone find either.
 */
export const projectReferences = pgTable(
  'project_references',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /** The project the reference sits on, and the one it points at. Both are projects the
     *  caller owns — enforced below, not merely checked. */
    projectId: uuid('project_id').notNull(),
    referencedProjectId: uuid('referenced_project_id').notNull(),

    /** ONE org, because both ends belong to it. Read by both composite FKs below, which is what
     *  makes "both ends are mine" unforgeable rather than a service rule someone has to
     *  remember. `project_links` needs two org columns precisely because its ends differ. */
    orgId: uuid('org_id').notNull(),

    /** Optional "why these are related", for whoever made it. Private to the owning org, like
     *  the row itself. */
    note: text('note'),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /*
     * Both composite, against `projects (id, org_id)` — the same trick `project_links`,
     * `rfq_recipients` and the quote tables use. Both read the SAME `org_id`, so a row naming a
     * project its org does not own cannot be inserted. A cross-org reference is not rejected by
     * a check; it is unstorable.
     *
     * NOT CASCADING, matching `project_links`: there is no project delete endpoint and no
     * soft-delete column, so this only arises in manual cleanup, and a reference is history as
     * much as it is a pointer.
     */
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_references_project_fk',
    }),
    foreignKey({
      columns: [t.referencedProjectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_references_referenced_fk',
    }),

    /*
     * One reference per UNORDERED pair: A→B and B→A are the same statement, so the second is a
     * collision rather than a new fact.
     *
     * A plain `unique (project_id, referenced_project_id)` would only stop the identical
     * direction, leaving the reverse free — and two rows for one relationship means the tab
     * shows the pair twice and unlinking means deleting both. Normalising with `least` and
     * `greatest` makes the constraint blind to which end was typed first, which is what
     * "these two are related" actually means.
     *
     * A functional index rather than a UNIQUE constraint because Postgres has no constraint
     * form for an expression; it enforces exactly the same thing.
     */
    uniqueIndex('uq_project_references_pair').on(
      sql`least(${t.projectId}, ${t.referencedProjectId})`,
      sql`greatest(${t.projectId}, ${t.referencedProjectId})`,
    ),

    // A project cannot reference itself.
    check('project_references_not_self', sql`${t.projectId} <> ${t.referencedProjectId}`),

    // The tab reads both ends (docs/43 §4), so both columns are led on.
    index('idx_project_references_project').on(t.projectId),
    index('idx_project_references_referenced').on(t.referencedProjectId),
  ],
);

export type ProjectReferenceRow = typeof projectReferences.$inferSelect;
