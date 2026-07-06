import { and, eq, inArray, isNull } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { bomFiles, csProjects } from '../../db/schema/index.js';

/** Component-sourcing data access — the only place this feature touches the DB. */
export type ProjectRow = typeof csProjects.$inferSelect;

export const createComponentSourcingRepository = (db: DbClient) => ({
  /**
   * Insert a project and attach one or more existing BOMs in one transaction. The
   * link lives on `bom_files.project_id`, so we insert the project first (for its
   * id) then claim the BOMs. The update's WHERE enforces — atomically, so there's
   * no TOCTOU race — that each BOM exists, belongs to this org, and isn't already
   * attached to another project. We then require the number of rows claimed to
   * equal the number of (distinct) ids asked for; any shortfall means at least one
   * BOM was missing, cross-org, or already linked, so the whole thing rolls back.
   */
  createWithBoms: async (
    values: typeof csProjects.$inferInsert,
    bomFileIds: string[],
  ): Promise<ProjectRow> =>
    db.transaction(async (tx) => {
      const uniqueIds = [...new Set(bomFileIds)];
      const [project] = await tx.orm.insert(csProjects).values(values).returning();

      const linked = await tx.orm
        .update(bomFiles)
        .set({ projectId: project.id, updatedAt: new Date() })
        .where(
          and(
            inArray(bomFiles.id, uniqueIds),
            eq(bomFiles.orgId, values.orgId),
            isNull(bomFiles.projectId),
          ),
        )
        .returning({ id: bomFiles.id });

      if (linked.length !== uniqueIds.length) {
        throw createError(
          409,
          'One or more BOM files were not found or are already linked to a project',
          { code: 'BOM_NOT_LINKABLE' },
        );
      }

      return project;
    }),

  /** A project scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<ProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(csProjects)
      .where(and(eq(csProjects.id, id), eq(csProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },
});

export type ComponentSourcingRepository = ReturnType<
  typeof createComponentSourcingRepository
>;
