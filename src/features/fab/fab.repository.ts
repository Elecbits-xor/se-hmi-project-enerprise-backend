import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import { documents, fabProjects, gerberFiles, projects } from '../../db/schema/index.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { addElecbitsRecipient } from '../rfq/rfq.repository.js';
import { createProjectPartiesRepository } from '../projects/project-parties.repository.js';

/** Fabrication project data access — the only place this feature touches fab_projects. */
export type FabProjectRow = typeof fabProjects.$inferSelect;

/** What a caller supplies to create a project: everything but the identity, which is
 *  minted by the `projects` supertype and copied down (see createWithFiles). */
export type NewFabProject = Omit<typeof fabProjects.$inferInsert, 'id'>;

export const createFabRepository = (db: DbClient) => ({
  /** The project's customer: owner org and creator. See project-parties.repository. */
  findCustomer: (projectId: string) =>
    createProjectPartiesRepository(db).findCustomer(projectId),
  /** Where the project was copied from, for its owner; null for an ordinary project. */
  findOrigin: (projectId: string, orgId: string) =>
    createProjectPartiesRepository(db).findOrigin(projectId, orgId),
  /**
   * Create a fabrication project and attach its Gerber archives, in one transaction.
   *
   * Two rows make a project: the `projects` supertype that owns the identity, and the
   * `fab_projects` detail that reuses that id. The file claims hang off that id.
   *
   * Each claim's WHERE demands the file exist, belong to this org, and not already be
   * linked — so the check and the write are one statement and there is no TOCTOU window.
   * A shortfall means at least one file was missing, cross-org, or already attached; we
   * can't say which without confirming whether another org's id exists, so all three
   * collapse into one 409. Any shortfall rolls the whole thing back, so a project never
   * exists half-linked.
   *
   * The vendor quote is deliberately NOT part of this transaction — see fab.service.ts.
   */
  createWithFiles: async (
    values: NewFabProject,
    gerberFileIds: string[],
    membershipId: string | null,
  ): Promise<FabProjectRow> =>
    db.transaction(async (tx) => {
      const { orgId } = values;
      const ids = [...new Set(gerberFileIds)];

      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId,
          type: 'pcb_fabrication',
          createdByMembershipId: membershipId,
        })
        .returning({ id: projects.id });

      const [project] = await tx.orm
        .insert(fabProjects)
        .values({ ...values, id: parent.id })
        .returning();

      const claimed = await tx.orm
        .update(gerberFiles)
        .set({ projectId: parent.id, updatedAt: new Date() })
        .where(
          and(
            inArray(gerberFiles.id, ids),
            eq(gerberFiles.orgId, orgId),
            isNull(gerberFiles.projectId),
          ),
        )
        .returning({ id: gerberFiles.id });

      if (claimed.length !== ids.length) {
        throw createError(
          409,
          'One or more Gerber files were not found or are already linked to a project',
          { code: 'GERBER_NOT_LINKABLE' },
        );
      }

      // Mirror the claim onto `documents` as a self-share, the way assembly and CS do.
      // Fabrication did NOT do this before: it claimed `gerber_files.project_id` and stopped
      // there, so a fab project's Gerbers were missing from the customer's own document list
      // filtered by project while an assembly project's were present — the same screen giving
      // a different answer per service type. A gerber_files id IS its document's id (subtype
      // of `documents`), so the claimed ids are reused directly. Audience is the creating org
      // on its customer face: this path is mounted on the customer tree only.
      await createDocumentsRepository(tx).createShares(
        {
          documentIds: claimed.map((g) => g.id),
          sharedByOrgId: orgId,
          projectId: parent.id,
          sharedByMembershipId: membershipId,
          audiences: [{ orgId, portalType: 'customer' }],
        },
        tx,
      );

      // Elecbits (the default vendor) is an RFQ recipient of every project from the start, so it
      // appears in the vendor inbox and can forward its API quotes without a manual share.
      await addElecbitsRecipient(tx, parent.id, orgId, membershipId);

      return project;
    }),

  /** A project scoped to its org (tenant isolation on read). */
  findById: async (orgId: string, id: string): Promise<FabProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabProjects)
      .where(and(eq(fabProjects.id, id), eq(fabProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** The Gerber file IDs attached to a project, oldest first. Scoped by org as well as
   *  project, so a caller only ever sees their own org's files. */
  findLinkedGerberFileIds: async (
    orgId: string,
    projectId: string,
  ): Promise<string[]> => {
    const rows = await db.orm
      .select({ id: gerberFiles.id })
      .from(gerberFiles)
      .where(and(eq(gerberFiles.projectId, projectId), eq(gerberFiles.orgId, orgId)))
      .orderBy(asc(gerberFiles.createdAt));
    return rows.map((r) => r.id);
  },

  /**
   * The gerber archives on a project, oldest first, with the name and the size — the mirror of
   * sourcing's `findBomFiles`, and for the same reason: the Summary lists a project's own files
   * and should not have to read the whole document store to learn what they are called.
   *
   * The size lives on the `documents` row every gerber file details, so it is joined rather than
   * duplicated. Scoped by org, so a caller only ever sees their own.
   */
  findGerberFiles: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; filename: string; filesize: number }[]> =>
    db.orm
      .select({
        id: gerberFiles.id,
        filename: gerberFiles.filename,
        filesize: documents.filesize,
      })
      .from(gerberFiles)
      .innerJoin(documents, eq(documents.id, gerberFiles.id))
      .where(and(eq(gerberFiles.projectId, projectId), eq(gerberFiles.orgId, orgId)))
      .orderBy(asc(gerberFiles.createdAt)),
});

export type FabRepository = ReturnType<typeof createFabRepository>;
