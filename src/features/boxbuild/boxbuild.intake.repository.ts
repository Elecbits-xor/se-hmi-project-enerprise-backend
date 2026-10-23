import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjects,
  boxbuildRequirementQueries,
  boxbuildSections,
  documents,
  organizations,
  orgRelationships,
} from '../../db/schema/index.js';

/** One project of the intake list, with the customer's name and what the progress needs. */
export type IntakeProjectListRow = Pick<
  typeof boxbuildProjects.$inferSelect,
  | 'id'
  | 'orgId'
  | 'projectName'
  | 'phase'
  | 'engagementMode'
  | 'boardsCount'
  | 'totalUnits'
  | 'firmwareBoardIndexes'
  | 'sourcingSections'
  | 'createdAt'
  | 'updatedAt'
  | 'requirementsSubmittedAt'
> & { customerName: string };

/** The stored facts about a customer document the intake reads, the download needs, and a
 *  reference attachment is rebuilt from. */
export type IntakeDocumentRow = Pick<
  typeof documents.$inferSelect,
  'id' | 'filename' | 'filetype' | 'filesize' | 'filekey' | 'filelocation' | 'createdAt'
>;

/** Escape LIKE/ILIKE metacharacters so a `%` or `_` typed in the search matches literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

const documentColumns = {
  id: documents.id,
  filename: documents.filename,
  filetype: documents.filetype,
  filesize: documents.filesize,
  filekey: documents.filekey,
  filelocation: documents.filelocation,
  createdAt: documents.createdAt,
};

/**
 * Data access for Elecbits' requirement intake. Reads CUSTOMER rows on Elecbits' behalf, so
 * every read is bounded either by the active customer→vendor link (the list) or by the customer
 * org the service resolved from that link (everything about one project) — never by anything
 * the caller sends.
 */
export const createBoxBuildIntakeRepository = (db: DbClient) => ({
  /**
   * A page of the box build projects of every customer holding an ACTIVE link with `vendorOrgId`
   * as its vendor, newest activity first, plus the total matching the filter.
   *
   * The link is joined here rather than resolved to a list of customer ids first: every
   * customer is auto-linked to Elecbits, so that list is the whole customer base, and an IN
   * list of it would grow with the platform. `(customer_org_id, vendor_org_id)` is unique, so
   * the join cannot repeat a project.
   */
  listProjects: async (opts: {
    vendorOrgId: string;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: IntakeProjectListRow[]; total: number }> => {
    const linked = and(
      eq(orgRelationships.customerOrgId, boxbuildProjects.orgId),
      eq(orgRelationships.vendorOrgId, opts.vendorOrgId),
      eq(orgRelationships.status, 'active'),
    );
    const filter = opts.search
      ? or(
          ilike(boxbuildProjects.projectName, likePattern(opts.search)),
          ilike(organizations.name, likePattern(opts.search)),
        )
      : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: boxbuildProjects.id,
          orgId: boxbuildProjects.orgId,
          projectName: boxbuildProjects.projectName,
          phase: boxbuildProjects.phase,
          engagementMode: boxbuildProjects.engagementMode,
          boardsCount: boxbuildProjects.boardsCount,
          totalUnits: boxbuildProjects.totalUnits,
          firmwareBoardIndexes: boxbuildProjects.firmwareBoardIndexes,
          sourcingSections: boxbuildProjects.sourcingSections,
          createdAt: boxbuildProjects.createdAt,
          updatedAt: boxbuildProjects.updatedAt,
          requirementsSubmittedAt: boxbuildProjects.requirementsSubmittedAt,
          customerName: organizations.name,
        })
        .from(boxbuildProjects)
        .innerJoin(orgRelationships, linked)
        .innerJoin(organizations, eq(organizations.id, boxbuildProjects.orgId))
        .where(filter)
        // The id as the unique tiebreaker, so offset paging cannot skip or repeat a row.
        .orderBy(desc(boxbuildProjects.updatedAt), desc(boxbuildProjects.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(boxbuildProjects)
        .innerJoin(orgRelationships, linked)
        .innerJoin(organizations, eq(organizations.id, boxbuildProjects.orgId))
        .where(filter),
    ]);
    return { rows, total };
  },

  /**
   * Which sections each of these projects has saved — addresses only, no payloads, which is all
   * the progress arithmetic needs and a fraction of what the rows weigh. The project ids come
   * from `listProjects`, so they are already bounded by the link.
   */
  listSectionAddresses: async (
    projectIds: readonly string[],
  ): Promise<{ projectId: string; section: string; boardIndex: number | null }[]> => {
    if (projectIds.length === 0) return [];
    return db.orm
      .select({
        projectId: boxbuildSections.projectId,
        section: boxbuildSections.section,
        boardIndex: boxbuildSections.boardIndex,
      })
      .from(boxbuildSections)
      .where(inArray(boxbuildSections.projectId, [...projectIds]));
  },

  /**
   * The customer's documents (customer face) among `namedIds` — the ids the service found named
   * by the project's saved sections and its queries, which is the whole of what the intake shows.
   *
   * Deliberately NOT "everything self-shared onto the project". A self-share is also what puts
   * the customer's PO to another vendor, the files it chatted to another vendor and the files of
   * another vendor's spec copy into its own file room, and Elecbits is itself one of the vendors
   * quoting the project. Only the requirement itself is Elecbits' to review.
   */
  listCustomerDocuments: async (
    customerOrgId: string,
    namedIds: readonly string[],
  ): Promise<IntakeDocumentRow[]> => {
    if (namedIds.length === 0) return [];
    return db.orm
      .select(documentColumns)
      .from(documents)
      .where(
        and(
          eq(documents.orgId, customerOrgId),
          eq(documents.portalType, 'customer'),
          inArray(documents.id, [...namedIds]),
        ),
      )
      .orderBy(desc(documents.createdAt), desc(documents.id));
  },

  /**
   * Those of `documentIds` that are customer documents ON this project the way the intake
   * detail lists them — named anywhere in a saved section payload (the original spec, not a
   * vendor's copy), or in one of its queries' attachments or answer files — checked in one
   * query. A missing id is simply absent, without saying which condition failed. Self-shares do
   * not count, for the reason `listCustomerDocuments` gives.
   *
   * File references can sit at any depth of a section payload, so the payloads are searched
   * recursively for an object whose `documentId` is the document's — the rule
   * `referencedDocumentIds` applies in TS, and the one the vendor download uses.
   */
  findCustomerDocuments: async (
    customerOrgId: string,
    projectId: string,
    documentIds: readonly string[],
  ): Promise<IntakeDocumentRow[]> => {
    if (documentIds.length === 0) return [];
    const idVar = sql`jsonb_build_object('id', ${documents.id}::text)`;
    return db.orm
      .select(documentColumns)
      .from(documents)
      .where(
        and(
          inArray(documents.id, [...documentIds]),
          eq(documents.orgId, customerOrgId),
          eq(documents.portalType, 'customer'),
          sql`(
            exists (
              select 1 from ${boxbuildSections}
               where ${boxbuildSections.projectId} = ${projectId}
                 and ${boxbuildSections.orgId} = ${customerOrgId}
                 and jsonb_path_exists(${boxbuildSections.data}, 'lax $.** ? (@.documentId == $id)', ${idVar})
            )
            or exists (
              select 1 from ${boxbuildRequirementQueries}
               where ${boxbuildRequirementQueries.projectId} = ${projectId}
                 and ${boxbuildRequirementQueries.orgId} = ${customerOrgId}
                 and jsonb_path_exists(
                       ${boxbuildRequirementQueries.attachments} || ${boxbuildRequirementQueries.answerFiles},
                       'lax $[*] ? (@.documentId == $id)',
                       ${idVar}
                     )
            )
          )`,
        ),
      );
  },
});

export type BoxBuildIntakeRepository = ReturnType<typeof createBoxBuildIntakeRepository>;
