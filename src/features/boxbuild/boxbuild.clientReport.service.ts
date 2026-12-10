import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type {
  BoxBuildClientReportEventKind,
  BoxBuildClientReportKind,
} from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import {
  toCustomerClientReport,
  toVendorClientReport,
} from './boxbuild.clientReport.dto.js';
import {
  createBoxBuildClientReportRepository,
  type BoxBuildClientReportRepository,
  type ClientReportHeader,
  type NewClientReportEvent,
} from './boxbuild.clientReport.repository.js';
import type {
  CustomerClientReportList,
  SaveClientReportInput,
  VendorClientReport,
  VendorClientReportList,
} from './boxbuild.clientReport.schema.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';

/** Who is acting on which project's report of which kind. */
export interface ClientReportActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

const reportNotFound = () =>
  createError(404, 'Your organization has no report of this kind on this project', {
    code: 'BOXBUILD_CLIENT_REPORT_NOT_FOUND',
  });

/** `revision` is the one stored now, null when there is no report of the kind yet. */
const staleReport = (revision: number | null) =>
  createError(409, 'The report changed since it was loaded; reload it', {
    code: 'BOXBUILD_CLIENT_REPORT_STALE',
    details: { revision },
  });

/**
 * Box build client reports: the BOM analysis, the VA/VE proposal, the costing, the market
 * benchmark and the project timeline a vendor shares with the customer beside its client quote,
 * one of each kind per (project, vendor org). Functions + DI.
 *
 * Simpler than the client quote on purpose: there is no working copy and no approval. A save
 * stores the document and publishes it in one step, as revision + 1; a withdraw takes it back
 * from the customer and keeps it for the next save. Every vendor entry point sits behind the
 * quote routes' gate, the RFQ share (`resolveQuotingProject`), and every read and write is then
 * scoped by the caller's VENDOR org. The customer reads published reports only.
 *
 * Every write is one transaction that locks the report row first, checks the state it just read,
 * and writes the change with its `boxbuild_client_report_events` row.
 */
export const createBoxBuildClientReportService = (deps: {
  db: DbClient;
  repo: BoxBuildClientReportRepository;
  /** The project read behind both gates: the RFQ share's and the customer's ownership. */
  projects: Pick<BoxBuildQuotesRepository, 'findProject'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  log: Logger;
}) => {
  const { db, repo, projects, rfq, log } = deps;

  const resolveProject = (actor: ClientReportActor) =>
    resolveQuotingProject({ rfq, repo: projects }, actor.projectId, actor.vendorOrgId);

  /** The report as this transaction left it, read on the transaction itself while the row is
   *  still locked, so the revision returned is this write's and not a later one's. */
  const writtenReport = async (
    reports: BoxBuildClientReportRepository,
    actor: ClientReportActor,
    kind: BoxBuildClientReportKind,
  ): Promise<VendorClientReport> => {
    const view = await reports.findReport(actor.projectId, actor.vendorOrgId, kind);
    if (!view) throw reportNotFound();
    return toVendorClientReport(view);
  };

  const eventOf = (
    report: Pick<
      ClientReportHeader,
      'id' | 'projectId' | 'vendorOrgId' | 'kind' | 'revision'
    >,
    kind: BoxBuildClientReportEventKind,
    actor: ClientReportActor,
  ): NewClientReportEvent => ({
    reportId: report.id,
    projectId: report.projectId,
    vendorOrgId: report.vendorOrgId,
    reportKind: report.kind,
    kind,
    revision: report.revision,
    actorMembershipId: actor.membershipId,
  });

  /** The org's reports on the project, published or withdrawn. */
  const listForVendor = async (
    actor: ClientReportActor,
  ): Promise<VendorClientReportList> => {
    await resolveProject(actor);
    const views = await repo.listForVendor(actor.projectId, actor.vendorOrgId);
    return { reports: views.map(toVendorClientReport) };
  };

  /**
   * Store the org's report of `kind` whole and publish it: create it at revision 1, or replace
   * it as revision + 1, published now by the caller either way. With `expectedRevision`, only
   * over that revision (409 BOXBUILD_CLIENT_REPORT_STALE with the stored one in
   * `details.revision`, null when there is none yet). `input.data` was validated against the
   * kind's schema on the route.
   */
  const saveForVendor = async (
    actor: ClientReportActor,
    kind: BoxBuildClientReportKind,
    input: SaveClientReportInput,
  ): Promise<{ created: boolean; report: VendorClientReport }> => {
    await resolveProject(actor);

    const saved = await db.transaction(async (tx) => {
      const reports = createBoxBuildClientReportRepository(tx);
      const now = new Date();
      let current = await reports.lockReport(actor.projectId, actor.vendorOrgId, kind);

      if (!current) {
        if (input.expectedRevision !== undefined) throw staleReport(null);
        const created = await reports.insertReport({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          kind,
          title: input.title,
          data: input.data,
          revision: 1,
          publishedAt: now,
          publishedByMembershipId: actor.membershipId,
          createdAt: now,
          updatedAt: now,
        });
        if (created) {
          await reports.insertEvent(eventOf(created, 'published', actor));
          return { created: true, report: await writtenReport(reports, actor, kind) };
        }
        // A concurrent first save committed between the lock and the insert. This save names
        // no revision it expects, so it replaces that one, as it would a moment later.
        current = await reports.lockReport(actor.projectId, actor.vendorOrgId, kind);
        if (!current) throw staleReport(null);
      }

      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== current.revision
      ) {
        throw staleReport(current.revision);
      }
      const updated = await reports.saveReport(current.id, {
        title: input.title,
        data: input.data,
        revision: current.revision + 1,
        publishedAt: now,
        publishedByMembershipId: actor.membershipId,
        updatedAt: now,
      });
      // The row is locked, so it cannot have gone; this only narrows the type.
      if (!updated) throw reportNotFound();
      await reports.insertEvent(eventOf(updated, 'published', actor));
      return { created: false, report: await writtenReport(reports, actor, kind) };
    });

    log.info(
      {
        reportId: saved.report.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind,
        revision: saved.report.revision,
        created: saved.created,
      },
      'box build client report published',
    );
    return saved;
  };

  /**
   * Take the org's report of `kind` back from the customer; the document stays for the next save.
   * 404 BOXBUILD_CLIENT_REPORT_NOT_FOUND when there is none, 409
   * BOXBUILD_CLIENT_REPORT_NOT_PUBLISHED when it is already withdrawn — the caller's view is out
   * of date.
   */
  const withdrawForVendor = async (
    actor: ClientReportActor,
    kind: BoxBuildClientReportKind,
  ): Promise<VendorClientReport> => {
    await resolveProject(actor);
    const outcome = await db.transaction(async (tx) => {
      const reports = createBoxBuildClientReportRepository(tx);
      const current = await reports.lockReport(actor.projectId, actor.vendorOrgId, kind);
      if (!current) throw reportNotFound();
      if (current.publishedAt === null) {
        throw createError(409, 'This report is not published to the customer', {
          code: 'BOXBUILD_CLIENT_REPORT_NOT_PUBLISHED',
          details: { revision: current.revision },
        });
      }
      const withdrawn = await reports.withdrawReport(current.id);
      if (!withdrawn) throw reportNotFound();
      await reports.insertEvent(eventOf(withdrawn, 'withdrawn', actor));
      return writtenReport(reports, actor, kind);
    });

    log.info(
      {
        reportId: outcome.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        kind,
        revision: outcome.revision,
      },
      'box build client report withdrawn',
    );
    return outcome;
  };

  /**
   * The customer's read: every vendor's PUBLISHED report on the customer's own project, newest
   * publish first. 404 for another org's project or one of another kind.
   */
  const listPublishedForCustomer = async (ctx: {
    customerOrgId: string;
    projectId: string;
  }): Promise<CustomerClientReportList> => {
    const project = await projects.findProject(ctx.customerOrgId, ctx.projectId);
    if (!project) throw createError(404, 'Box build project not found');
    const rows = await repo.listPublished(ctx.customerOrgId, ctx.projectId);
    log.debug(
      { projectId: ctx.projectId, published: rows.length },
      'published client reports read by the customer',
    );
    return { reports: rows.map(toCustomerClientReport) };
  };

  return { listForVendor, saveForVendor, withdrawForVendor, listPublishedForCustomer };
};

export type BoxBuildClientReportService = ReturnType<
  typeof createBoxBuildClientReportService
>;
