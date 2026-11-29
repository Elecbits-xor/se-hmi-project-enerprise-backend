import { and, asc, desc, eq, getTableColumns, isNotNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildClientReportEvents,
  boxbuildClientReports,
  boxbuildProjects,
  memberships,
  organizations,
  users,
  type BoxBuildClientReportRow,
  type NewBoxBuildClientReport,
  type NewBoxBuildClientReportEvent,
} from '../../db/schema/index.js';
import type { BoxBuildClientReportKind } from '../../shared/constants/constants.js';
import type { ClientReportData } from './boxbuild.clientReport.schema.js';

/** A report row without its document — what a write locks, checks and returns. */
export type ClientReportHeader = Omit<BoxBuildClientReportRow, 'data'>;

/** The vendor's view of a report, with the name of who published it (membership -> user). */
export type ClientReportView = BoxBuildClientReportRow & {
  publishedByName: string | null;
};

/** One vendor's PUBLISHED report, as the customer reads it. */
export type PublishedClientReportRow = {
  id: string;
  kind: BoxBuildClientReportKind;
  vendorOrgId: string;
  vendorOrgName: string;
  title: string;
  revision: number;
  publishedAt: Date;
  data: ClientReportData;
};

/** What a save writes over a report: the document, a new revision, and its publication. */
export type ClientReportSave = Pick<
  NewBoxBuildClientReport,
  'title' | 'data' | 'revision' | 'publishedAt' | 'publishedByMembershipId' | 'updatedAt'
>;

export type NewClientReportEvent = Omit<NewBoxBuildClientReportEvent, 'id' | 'createdAt'>;

const publisher = alias(memberships, 'client_report_publisher');
const publisherUser = alias(users, 'client_report_publisher_user');

/**
 * Box build client report data access — the only place the client report tables are touched.
 * Vendor reads and writes are scoped by (project, VENDOR org, kind): a report is that vendor's own
 * document, and another vendor's on the same project resolves to nothing. The customer read is
 * scoped by the CUSTOMER org that owns the project and returns published reports only. The
 * service has already passed the project's gate.
 */
export const createBoxBuildClientReportRepository = (db: DbClient) => {
  const reports = boxbuildClientReports;
  const { data: _data, ...headerColumns } = getTableColumns(reports);
  const scope = (projectId: string, vendorOrgId: string) =>
    and(eq(reports.projectId, projectId), eq(reports.vendorOrgId, vendorOrgId));

  const selectViews = () =>
    db.orm
      .select({
        ...getTableColumns(reports),
        // The full name only, never the email.
        publishedByName: publisherUser.fullName,
      })
      .from(reports)
      .leftJoin(publisher, eq(publisher.id, reports.publishedByMembershipId))
      .leftJoin(publisherUser, eq(publisherUser.id, publisher.userId));

  return {
    /** The org's reports on the project, whole and with names, in kind order. */
    listForVendor: async (
      projectId: string,
      vendorOrgId: string,
    ): Promise<ClientReportView[]> =>
      selectViews().where(scope(projectId, vendorOrgId)).orderBy(asc(reports.kind)),

    /** One of the org's reports, whole and with names. Undefined when it has none of the kind. */
    findReport: async (
      projectId: string,
      vendorOrgId: string,
      kind: BoxBuildClientReportKind,
    ): Promise<ClientReportView | undefined> => {
      const [row] = await selectViews()
        .where(and(scope(projectId, vendorOrgId), eq(reports.kind, kind)))
        .limit(1);
      return row;
    },

    /**
     * Lock the org's report of a kind for a change and return it as it stands under the lock,
     * without its document. Every write takes this first, so two saves, or a save and a
     * withdraw, cannot both pass their check on the same state. Must run inside a transaction.
     */
    lockReport: async (
      projectId: string,
      vendorOrgId: string,
      kind: BoxBuildClientReportKind,
    ): Promise<ClientReportHeader | undefined> => {
      const [row] = await db.orm
        .select(headerColumns)
        .from(reports)
        .where(and(scope(projectId, vendorOrgId), eq(reports.kind, kind)))
        .for('update');
      return row;
    },

    /**
     * Create the org's report of a kind. Undefined when one already exists — a concurrent first
     * save that committed first — rather than a unique-violation 500.
     */
    insertReport: async (
      values: NewBoxBuildClientReport,
    ): Promise<ClientReportHeader | undefined> => {
      const [row] = await db.orm
        .insert(reports)
        .values(values)
        .onConflictDoNothing({
          target: [reports.projectId, reports.vendorOrgId, reports.kind],
        })
        .returning(headerColumns);
      return row;
    },

    /** Replace a report the caller has locked, and publish it. */
    saveReport: async (
      reportId: string,
      values: ClientReportSave,
    ): Promise<ClientReportHeader | undefined> => {
      const [row] = await db.orm
        .update(reports)
        .set(values)
        .where(eq(reports.id, reportId))
        .returning(headerColumns);
      return row;
    },

    /** Take a report back from the customer. The document stays. */
    withdrawReport: async (reportId: string): Promise<ClientReportHeader | undefined> => {
      const [row] = await db.orm
        .update(reports)
        .set({ publishedAt: null, publishedByMembershipId: null })
        .where(eq(reports.id, reportId))
        .returning(headerColumns);
      return row;
    },

    insertEvent: async (event: NewClientReportEvent): Promise<void> => {
      await db.orm.insert(boxbuildClientReportEvents).values(event);
    },

    /**
     * Every vendor's PUBLISHED report on the customer's project, newest publish first. Scoped by
     * the customer org through the project; a withdrawn report is not in the result.
     */
    listPublished: async (
      customerOrgId: string,
      projectId: string,
    ): Promise<PublishedClientReportRow[]> => {
      const rows = await db.orm
        .select({
          id: reports.id,
          kind: reports.kind,
          vendorOrgId: reports.vendorOrgId,
          vendorOrgName: organizations.name,
          title: reports.title,
          revision: reports.revision,
          publishedAt: reports.publishedAt,
          data: reports.data,
        })
        .from(reports)
        .innerJoin(
          boxbuildProjects,
          and(
            eq(boxbuildProjects.id, reports.projectId),
            eq(boxbuildProjects.orgId, customerOrgId),
          ),
        )
        .innerJoin(organizations, eq(organizations.id, reports.vendorOrgId))
        .where(and(eq(reports.projectId, projectId), isNotNull(reports.publishedAt)))
        .orderBy(desc(reports.publishedAt), asc(reports.id));
      // The filter above already holds publishedAt to a value; this tells the type system.
      return rows.flatMap(({ publishedAt, ...row }) =>
        publishedAt === null ? [] : [{ ...row, publishedAt }],
      );
    },
  };
};

export type BoxBuildClientReportRepository = ReturnType<
  typeof createBoxBuildClientReportRepository
>;
