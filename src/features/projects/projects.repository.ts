import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { assemblyProjects, csProjects } from '../../db/schema/index.js';

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` are matched literally, not as
 *  wildcards (`\` is Postgres's default ILIKE escape char). */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * Projects data access. Each project TYPE lives in its own table, so this layer has
 * one query per source; the service picks the source(s) from the `type` filter and
 * tags each row. Today the only source is cs_projects (component sourcing).
 */

/** The type-agnostic summary columns, shared by every source query. */
export interface ProjectSummaryRow {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  createdByMembershipId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A page of summary rows plus the total matching the filter (for the envelope). */
export interface ProjectPage {
  rows: ProjectSummaryRow[];
  total: number;
}

export const createProjectsRepository = (db: DbClient) => ({
  /**
   * A page of component-sourcing projects for an org, newest first. Scoped by org_id
   * (tenant isolation), and returns the total so the caller can build the page
   * envelope without a second round of its own.
   */
  listComponentSourcing: async (
    orgId: string,
    opts: { search?: string; limit: number; offset: number },
  ): Promise<ProjectPage> => {
    // Org scope always; a non-empty search additionally matches name OR description
    // (case-insensitive). Applied to BOTH the page and the count so `total` reflects
    // the filter. `undefined` conditions are ignored by `and`/`or`.
    const scope = and(
      eq(csProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(csProjects.name, likePattern(opts.search)),
            ilike(csProjects.description, likePattern(opts.search)),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: csProjects.id,
          orgId: csProjects.orgId,
          name: csProjects.name,
          description: csProjects.description,
          createdByMembershipId: csProjects.createdByMembershipId,
          createdAt: csProjects.createdAt,
          updatedAt: csProjects.updatedAt,
        })
        .from(csProjects)
        .where(scope)
        // id is the unique tiebreaker: created_at can tie (same-ms inserts), and with
        // offset paging a non-unique sort key can skip or duplicate rows across pages.
        .orderBy(desc(csProjects.createdAt), desc(csProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(csProjects)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of PCB-assembly projects for an org, newest first. Same contract as
   * listComponentSourcing — the two are deliberately parallel, since each project
   * kind pages its own detail table (see projects.source.ts).
   */
  listPcbAssembly: async (
    orgId: string,
    opts: { search?: string; limit: number; offset: number },
  ): Promise<ProjectPage> => {
    const scope = and(
      eq(assemblyProjects.orgId, orgId),
      opts.search
        ? or(
            ilike(assemblyProjects.name, likePattern(opts.search)),
            ilike(assemblyProjects.description, likePattern(opts.search)),
          )
        : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: assemblyProjects.id,
          orgId: assemblyProjects.orgId,
          name: assemblyProjects.name,
          description: assemblyProjects.description,
          createdByMembershipId: assemblyProjects.createdByMembershipId,
          createdAt: assemblyProjects.createdAt,
          updatedAt: assemblyProjects.updatedAt,
        })
        .from(assemblyProjects)
        .where(scope)
        .orderBy(desc(assemblyProjects.createdAt), desc(assemblyProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(assemblyProjects)
        .where(scope),
    ]);
    return { rows, total };
  },
});

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
