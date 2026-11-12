import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  boxbuildProjects,
  fabProjects,
  projectReferences,
  projects,
  sourcingProjects,
} from '../../db/schema/index.js';
import type { ProjectType } from '../../shared/constants/constants.js';

/**
 * The only place project references touch the database (docs/43).
 *
 * Deliberately shares no query helper with `project-copy.repository.ts`. The two write rows that
 * look alike and mean opposite things — a copy carries pricing back to a customer, a reference
 * carries nothing — and keeping them unconnected is how a future caller cannot reach for the
 * wrong one.
 */

/** A reference row as stored. The other end's NAME is resolved separately — see
 *  `findProjectSummaries` for why. */
export type ProjectReferenceRow = {
  id: string;
  projectId: string;
  referencedProjectId: string;
  note: string | null;
  createdAt: Date;
};

/** A project's display identity, whichever of the four kinds it is. */
export type ProjectSummary = { id: string; name: string; type: ProjectType };

export const createProjectReferenceRepository = (db: DbClient) => ({
  /**
   * Every reference on a project, from both ends.
   *
   * One query with an `OR` rather than two reads: the table holds one row per relationship and
   * the tab shows it from whichever end is open (docs/43 §4).
   *
   * **Scoped to the caller's org.** Redundant today — the composite foreign keys already make a
   * row naming another org's project unstorable — and kept because the scope is what the
   * visibility rule actually says, and a reader should not have to derive it from two FKs.
   */
  listForProject: async (
    orgId: string,
    projectId: string,
  ): Promise<ProjectReferenceRow[]> =>
    db.orm
      .select({
        id: projectReferences.id,
        projectId: projectReferences.projectId,
        referencedProjectId: projectReferences.referencedProjectId,
        note: projectReferences.note,
        createdAt: projectReferences.createdAt,
      })
      .from(projectReferences)
      .where(
        and(
          eq(projectReferences.orgId, orgId),
          or(
            eq(projectReferences.projectId, projectId),
            eq(projectReferences.referencedProjectId, projectId),
          ),
        ),
      )
      .orderBy(projectReferences.createdAt),

  /**
   * Display identity for a set of projects, whichever kind each is.
   *
   * Its own query rather than joins on the list above. A project's name lives on its DETAIL
   * table, so naming one end costs four left joins and a coalesce — and the list has two ends to
   * name. Eight aliased joins to save one round trip is a bad trade against a query nobody can
   * read; this batches every id from both ends into a single `IN`.
   *
   * Box build calls the column `project_name`; the other three call it `name`.
   */
  findProjectSummaries: async (ids: string[]): Promise<ProjectSummary[]> => {
    if (ids.length === 0) return [];
    return db.orm
      .select({
        id: projects.id,
        type: projects.type,
        name: sql<string>`coalesce(${sourcingProjects.name}, ${assemblyProjects.name}, ${fabProjects.name}, ${boxbuildProjects.projectName})`,
      })
      .from(projects)
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, projects.id))
      .leftJoin(assemblyProjects, eq(assemblyProjects.id, projects.id))
      .leftJoin(fabProjects, eq(fabProjects.id, projects.id))
      .leftJoin(boxbuildProjects, eq(boxbuildProjects.id, projects.id))
      .where(inArray(projects.id, ids));
  },

  /** Does this org own this project? The composite FKs enforce it too — this exists so the
   *  service can answer 404 rather than let a constraint violation surface as a 500. */
  ownsProject: async (orgId: string, projectId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
      .limit(1);
    return rows.length > 0;
  },

  /**
   * An existing reference between these two projects, **in either direction**.
   *
   * Matches `uq_project_references_pair`, which normalises the pair with `least`/`greatest`: the
   * two projects are related or they are not, and which end was typed first is not a second
   * fact. Looking only for the exact direction would let the service wave through a reverse that
   * the index then rejects as a constraint violation — an error nobody can act on.
   */
  findExistingPair: async (
    orgId: string,
    projectId: string,
    referencedProjectId: string,
  ): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: projectReferences.id })
      .from(projectReferences)
      .where(
        and(
          eq(projectReferences.orgId, orgId),
          or(
            and(
              eq(projectReferences.projectId, projectId),
              eq(projectReferences.referencedProjectId, referencedProjectId),
            ),
            and(
              eq(projectReferences.projectId, referencedProjectId),
              eq(projectReferences.referencedProjectId, projectId),
            ),
          ),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insert: async (row: {
    orgId: string;
    projectId: string;
    referencedProjectId: string;
    note?: string | null;
    createdByMembershipId?: string | null;
  }): Promise<ProjectReferenceRow> => {
    const [inserted] = await db.orm.insert(projectReferences).values(row).returning({
      id: projectReferences.id,
      projectId: projectReferences.projectId,
      referencedProjectId: projectReferences.referencedProjectId,
      note: projectReferences.note,
      createdAt: projectReferences.createdAt,
    });
    return inserted;
  },

  /** Removes a reference the caller's org made. Scoped by `org_id` so one org cannot delete
   *  another's row by guessing an id; returns whether anything was removed. */
  remove: async (orgId: string, referenceId: string): Promise<boolean> => {
    const removed = await db.orm
      .delete(projectReferences)
      .where(
        and(eq(projectReferences.id, referenceId), eq(projectReferences.orgId, orgId)),
      )
      .returning({ id: projectReferences.id });
    return removed.length > 0;
  },
});

export type ProjectReferenceRepository = ReturnType<
  typeof createProjectReferenceRepository
>;
