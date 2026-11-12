import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildSections,
  boxbuildSectionVendorSpecs,
  documentShares,
  documents,
  memberships,
  users,
} from '../../db/schema/index.js';

/** The stored facts about a requirement file the vendor download needs. */
export type BoxBuildRequirementFileRow = Pick<
  typeof documents.$inferSelect,
  'id' | 'filename' | 'filetype' | 'filesize' | 'filekey' | 'createdAt'
>;

/** A requirement file as the vendor's list shows it: no storage key, plus who uploaded it. */
export type BoxBuildRequirementFileListRow = Pick<
  typeof documents.$inferSelect,
  'id' | 'filename' | 'filetype' | 'filesize' | 'createdAt'
> & { uploaderName: string | null };

/**
 * The customer's own self-share placing a document on THIS project, which a section save writes
 * for every file the section names. One predicate for the single-file read and the list, so the
 * two cannot disagree about what counts as being on the project.
 */
const selfSharedOn = (customerOrgId: string, projectId: string) =>
  and(
    eq(documentShares.documentId, documents.id),
    eq(documentShares.projectId, projectId),
    eq(documentShares.sharedByOrgId, customerOrgId),
    eq(documentShares.sharedWithOrgId, customerOrgId),
    eq(documentShares.sharedWithPortal, 'customer'),
  );

/**
 * Data access for box build requirement files, read on a vendor's behalf. Every read is
 * scoped by the CUSTOMER org the RFQ gate resolved, never by anything the vendor sends.
 */
export const createBoxBuildFilesRepository = (db: DbClient) => ({
  /**
   * One requirement file of a customer's box build, IF all three hold — checked in one query:
   *
   *   - the customer owns it, under its customer face;
   *   - the customer's own self-share places it on THIS project, which a section save writes
   *     for every file the section names;
   *   - a saved section of this project, AS THIS VENDOR READS IT, still names it. That is the
   *     vendor's own copy where the customer has answered one of its change requests and the
   *     original otherwise, so a file only in another vendor's copy is not served to this one.
   *     A self-share outlives the edit that removed the file from the form, and a file the
   *     customer took back out is not part of what vendors are pricing.
   *
   * Undefined otherwise, without saying which condition failed — a vendor learns nothing
   * about files it was not meant to see.
   */
  findRequirementFile: async (
    customerOrgId: string,
    projectId: string,
    documentId: string,
    vendorOrgId: string,
  ): Promise<BoxBuildRequirementFileRow | undefined> => {
    const rows = await db.orm
      .select({
        id: documents.id,
        filename: documents.filename,
        filetype: documents.filetype,
        filesize: documents.filesize,
        filekey: documents.filekey,
        createdAt: documents.createdAt,
      })
      .from(documents)
      .innerJoin(documentShares, selfSharedOn(customerOrgId, projectId))
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.orgId, customerOrgId),
          eq(documents.portalType, 'customer'),
          // A file reference can sit at any depth of a section payload (a stage's dropzones,
          // Component Sourcing's bomSets), so the payload is searched recursively for an object
          // whose `documentId` is this one — the same rule `referencedDocumentIds` applies in TS.
          sql`exists (
            select 1 from ${boxbuildSections}
              left join ${boxbuildSectionVendorSpecs}
                on ${boxbuildSectionVendorSpecs.sectionId} = ${boxbuildSections.id}
               and ${boxbuildSectionVendorSpecs.vendorOrgId} = ${vendorOrgId}
             where ${boxbuildSections.projectId} = ${projectId}
               and ${boxbuildSections.orgId} = ${customerOrgId}
               and jsonb_path_exists(
                     coalesce(${boxbuildSectionVendorSpecs.data}, ${boxbuildSections.data}),
                     'lax $.** ? (@.documentId == $id)',
                     jsonb_build_object('id', ${documentId}::text)
                   )
          )`,
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Those of `documentIds` — the ids the service found named by the project's sections as this
   * vendor reads them — that the customer owns under its customer face and has placed on THIS
   * project: the other two conditions of `findRequirementFile`, so a file is listed exactly when
   * the single-file read would serve it. Unordered; the service orders by placement.
   */
  listRequirementFiles: async (
    customerOrgId: string,
    projectId: string,
    documentIds: readonly string[],
  ): Promise<BoxBuildRequirementFileListRow[]> => {
    if (documentIds.length === 0) return [];
    // At most one row per document: the self-share is unique per (document, project, audience).
    return db.orm
      .select({
        id: documents.id,
        filename: documents.filename,
        filetype: documents.filetype,
        filesize: documents.filesize,
        createdAt: documents.createdAt,
        uploaderName: users.fullName,
      })
      .from(documents)
      .innerJoin(documentShares, selfSharedOn(customerOrgId, projectId))
      .leftJoin(memberships, eq(memberships.id, documents.uploadedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          inArray(documents.id, [...documentIds]),
          eq(documents.orgId, customerOrgId),
          eq(documents.portalType, 'customer'),
        ),
      );
  },
});

export type BoxBuildFilesRepository = ReturnType<typeof createBoxBuildFilesRepository>;
