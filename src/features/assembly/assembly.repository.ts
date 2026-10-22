import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  bomFiles,
  documents,
  gerberFiles,
  pnpFiles,
  projects,
} from '../../db/schema/index.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { addElecbitsRecipient } from '../rfq/rfq.repository.js';
import type { LinkedFiles } from './assembly.types.js';
import { createProjectPartiesRepository } from '../projects/project-parties.repository.js';

/** Assembly data access — the only place this feature touches the DB. */
export type AssemblyProjectRow = typeof assemblyProjects.$inferSelect;

/** What a caller supplies to create a project: everything but the identity, which
 *  is minted by the `projects` supertype and copied down (see createWithFiles). */
export type NewAssemblyProject = Omit<typeof assemblyProjects.$inferInsert, 'id'>;

/** The already-uploaded files a create attaches, by kind. */
export interface FileIdsToLink {
  bomFileIds: string[];
  gerberFileIds: string[];
  pnpFileIds: string[];
}

/**
 * Every claim's WHERE demands the file exist, belong to this org, and not already
 * be linked — so the check and the write are one statement and there is no TOCTOU
 * window. A shortfall in the returned count means at least one file was missing,
 * cross-org, or already attached; we can't tell which without leaking whether
 * another org's id exists, so all three collapse into one 409.
 */
const assertAllClaimed = (claimed: number, asked: number, kind: string, code: string) => {
  if (claimed !== asked) {
    throw createError(
      409,
      `One or more ${kind} files were not found or are already linked to a project`,
      { code },
    );
  }
};

export const createAssemblyRepository = (db: DbClient) => ({
  /** The project's customer: owner org and creator. See project-parties.repository. */
  findCustomer: (projectId: string) =>
    createProjectPartiesRepository(db).findCustomer(projectId),
  /** Where the project was copied from, for its owner; null for an ordinary project. */
  findOrigin: (projectId: string, orgId: string) =>
    createProjectPartiesRepository(db).findOrigin(projectId, orgId),
  /**
   * Create an assembly project and attach its files, in one transaction.
   *
   * A project is two rows: the `projects` supertype that owns the identity and the
   * `assembly_projects` detail that reuses that id, so the supertype goes in first
   * and its id is copied down. The file claims hang off that id. Any shortfall on
   * any claim rolls the whole thing back, so a project never exists half-linked.
   *
   * No BOM line items are materialized: nothing in an assembly project is quoted
   * yet (docs/12 §3.8), so the BOM is linked as a record of what is on the board.
   */
  createWithFiles: async (
    values: NewAssemblyProject,
    files: FileIdsToLink,
    membershipId: string,
  ): Promise<AssemblyProjectRow> =>
    db.transaction(async (tx) => {
      const { orgId } = values;
      const bomIds = [...new Set(files.bomFileIds)];
      const gerberIds = [...new Set(files.gerberFileIds)];
      const pnpIds = [...new Set(files.pnpFileIds)];

      const [parent] = await tx.orm
        .insert(projects)
        .values({
          orgId,
          type: 'pcb_assembly',
          createdByMembershipId: membershipId,
        })
        .returning({ id: projects.id });

      const [project] = await tx.orm
        .insert(assemblyProjects)
        .values({ ...values, id: parent.id })
        .returning();

      const now = new Date();

      const claimedBoms = await tx.orm
        .update(bomFiles)
        .set({ projectId: parent.id, updatedAt: now })
        .where(
          and(
            inArray(bomFiles.id, bomIds),
            eq(bomFiles.orgId, orgId),
            isNull(bomFiles.projectId),
          ),
        )
        .returning({ id: bomFiles.id });
      assertAllClaimed(claimedBoms.length, bomIds.length, 'BOM', 'BOM_NOT_LINKABLE');

      const claimedGerberIds: string[] = [];
      if (gerberIds.length > 0) {
        const claimedGerbers = await tx.orm
          .update(gerberFiles)
          .set({ projectId: parent.id, updatedAt: now })
          .where(
            and(
              inArray(gerberFiles.id, gerberIds),
              eq(gerberFiles.orgId, orgId),
              isNull(gerberFiles.projectId),
            ),
          )
          .returning({ id: gerberFiles.id });
        assertAllClaimed(
          claimedGerbers.length,
          gerberIds.length,
          'Gerber',
          'GERBER_NOT_LINKABLE',
        );
        claimedGerberIds.push(...claimedGerbers.map((g) => g.id));
      }

      const claimedPnps = await tx.orm
        .update(pnpFiles)
        .set({ projectId: parent.id, updatedAt: now })
        .where(
          and(
            inArray(pnpFiles.id, pnpIds),
            eq(pnpFiles.orgId, orgId),
            isNull(pnpFiles.projectId),
          ),
        )
        .returning({ id: pnpFiles.id });
      assertAllClaimed(
        claimedPnps.length,
        pnpIds.length,
        'Pick & Place',
        'PNP_NOT_LINKABLE',
      );

      // A document has no project link of its own any more, so the claim is mirrored as a
      // self-share — otherwise "all the paperwork for this project" would omit the very
      // files the project was created from. Audience is the creating org on its customer
      // face: this path is mounted on the customer tree only, so the files are customer-side
      // by construction. A typed file's id IS its document's id (they are subtypes of
      // `documents`), so the claimed ids can be reused directly. Inside this transaction, so
      // it lands or rolls back with the claim itself.
      await createDocumentsRepository(tx).createShares(
        {
          documentIds: [
            ...claimedBoms.map((b) => b.id),
            ...claimedGerberIds,
            ...claimedPnps.map((p) => p.id),
          ],
          sharedByOrgId: orgId,
          projectId: parent.id,
          sharedByMembershipId: membershipId,
          audiences: [{ orgId, portalType: 'customer' }],
        },
        tx,
      );

      // Elecbits (the default vendor) is an RFQ recipient of every project from the start.
      await addElecbitsRecipient(tx, parent.id, orgId, membershipId);

      return project;
    }),

  /** A project scoped to its org (tenant isolation on read). */
  findById: async (
    orgId: string,
    id: string,
  ): Promise<AssemblyProjectRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyProjects)
      .where(and(eq(assemblyProjects.id, id), eq(assemblyProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * The files attached to a project, oldest first per kind, with name and size.
   *
   * Each query is scoped by org as well as project so a caller only ever sees their own org's
   * files. The size lives on the `documents` row each file details, so it is joined rather than
   * duplicated — the same shape as sourcing's `findBomFiles` and fab's `findGerberFiles`, which
   * exist for the same reason: the Summary lists a project's own files and should not have to
   * read the whole document store to learn what they are called.
   */
  findLinkedFiles: async (orgId: string, projectId: string): Promise<LinkedFiles> => {
    const [bomRows, gerberRows, pnpRows] = await Promise.all([
      db.orm
        .select({
          id: bomFiles.id,
          filename: bomFiles.filename,
          filesize: documents.filesize,
        })
        .from(bomFiles)
        .innerJoin(documents, eq(documents.id, bomFiles.id))
        .where(and(eq(bomFiles.projectId, projectId), eq(bomFiles.orgId, orgId)))
        .orderBy(asc(bomFiles.createdAt)),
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
      db.orm
        .select({
          id: pnpFiles.id,
          filename: pnpFiles.filename,
          filesize: documents.filesize,
        })
        .from(pnpFiles)
        .innerJoin(documents, eq(documents.id, pnpFiles.id))
        .where(and(eq(pnpFiles.projectId, projectId), eq(pnpFiles.orgId, orgId)))
        .orderBy(asc(pnpFiles.createdAt)),
    ]);
    return { bomFiles: bomRows, gerberFiles: gerberRows, pnpFiles: pnpRows };
  },
});

export type AssemblyRepository = ReturnType<typeof createAssemblyRepository>;
