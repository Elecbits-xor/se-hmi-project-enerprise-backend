import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { BoxBuildClientQuoteEventKind } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import {
  toCustomerClientQuote,
  toVendorClientQuote,
} from './boxbuild.clientQuote.dto.js';
import type { ClientQuoteImportRunner } from './boxbuild.clientQuote.import.runner.js';
import {
  createBoxBuildClientQuoteRepository,
  type BoxBuildClientQuoteRepository,
  type ClientQuoteHeader,
  type NewClientQuoteEvent,
} from './boxbuild.clientQuote.repository.js';
import type {
  ClientQuoteImport,
  ClientQuoteRevisionInput,
  CustomerClientQuoteList,
  SaveClientQuoteInput,
  VendorClientQuote,
  VendorClientQuoteResponse,
} from './boxbuild.clientQuote.schema.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';

/** Who is acting on which project — what every vendor client quote call needs. */
export interface ClientQuoteActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

/** A workbook as the import route received it. */
export interface ClientQuoteWorkbook {
  fileName: string;
  buffer: Buffer;
}

const quoteNotFound = () =>
  createError(404, 'Your organization has no client quote on this project', {
    code: 'BOXBUILD_CLIENT_QUOTE_NOT_FOUND',
  });

/** `revision` is the one stored now, null when there is no quote any more. */
const staleQuote = (revision: number | null) =>
  createError(409, 'The client quote changed since it was loaded; reload it', {
    code: 'BOXBUILD_CLIENT_QUOTE_STALE',
    details: { revision },
  });

/**
 * Box build client quotes: the "For Customer" table a vendor imports from its costing workbook,
 * one per (project, vendor org), approved and then published to the customer. Functions + DI.
 *
 * The working copy moves through two stages. Every save stores it whole as a new revision in
 * `draft`, clearing any approval; approving marks the current revision `approved`; only an
 * approved revision can be published, and publishing copies it to the copy the customer reads.
 * Approve and publish each name the revision the caller reviewed (`expectedRevision`), so a save
 * landing in between is a 409, never approved or published unseen.
 *
 * Every vendor entry point sits behind the quote routes' gate — the RFQ share
 * (`resolveQuotingProject`: a project never shared with the vendor is a 404, a revoked
 * relationship a 403) — but not behind submitted requirements, as the assembly SOP is not. The
 * exception is taking the quote back (withdraw, delete), which stays open once the relationship
 * has ended. Every read and write is then scoped by the caller's VENDOR org.
 *
 * The customer reads published copies only, so what the customer sees changes only when the
 * vendor publishes or withdraws. Every write is one transaction that locks the quote row first,
 * checks the state it just read, and writes the change with its `boxbuild_client_quote_events`
 * row — the audit trail, there being no `audit_log` table. `db` is a dependency for that reason.
 */
export const createBoxBuildClientQuoteService = (deps: {
  db: DbClient;
  repo: BoxBuildClientQuoteRepository;
  /** The project read behind both gates: the RFQ share's and the customer's ownership. */
  projects: Pick<BoxBuildQuotesRepository, 'findProject'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead'>;
  /** Parses a workbook on its own thread, under the process's limits. */
  imports: Pick<ClientQuoteImportRunner, 'run'>;
  log: Logger;
}) => {
  const { db, repo, projects, rfq, imports, log } = deps;

  const resolveProject = (actor: ClientQuoteActor) =>
    resolveQuotingProject({ rfq, repo: projects }, actor.projectId, actor.vendorOrgId);

  /**
   * The gate for taking the quote back — withdraw and delete. The project must have been shared
   * with this vendor (404 otherwise), but the relationship may since have ended: a vendor whose
   * access was revoked must still be able to pull its prices back from the customer and delete
   * them. Nothing else of the project opens to it. Returns whether the relationship is still
   * active, for the log.
   */
  const resolveRetractableProject = async (actor: ClientQuoteActor): Promise<boolean> => {
    const { customerOrgId, writable } = await rfq.resolveSharedVendorRead(
      actor.projectId,
      actor.vendorOrgId,
    );
    if (!(await projects.findProject(customerOrgId, actor.projectId))) {
      throw createError(404, 'Box build project not found');
    }
    return writable;
  };

  /**
   * The quote as this transaction left it, read on the transaction itself while the row is still
   * locked — what every write returns. A read after commit could hand the client a later save's
   * revision as if it were its own, and its next call would then act on a revision it never saw.
   */
  const writtenQuote = async (
    clientQuotes: BoxBuildClientQuoteRepository,
    actor: ClientQuoteActor,
  ): Promise<VendorClientQuote> => {
    const view = await clientQuotes.findQuote(actor.projectId, actor.vendorOrgId);
    if (!view) throw quoteNotFound();
    return toVendorClientQuote(view);
  };

  const eventOf = (
    quote: Pick<ClientQuoteHeader, 'id' | 'projectId' | 'vendorOrgId' | 'revision'>,
    kind: BoxBuildClientQuoteEventKind,
    actor: ClientQuoteActor,
    note: string | null = null,
  ): NewClientQuoteEvent => ({
    quoteId: quote.id,
    projectId: quote.projectId,
    vendorOrgId: quote.vendorOrgId,
    actorMembershipId: actor.membershipId,
    kind,
    revision: quote.revision,
    note,
  });

  /** The org's quote on the project with its working copy, or null when it has none yet. */
  const getForVendor = async (
    actor: ClientQuoteActor,
  ): Promise<VendorClientQuoteResponse> => {
    await resolveProject(actor);
    const view = await repo.findQuote(actor.projectId, actor.vendorOrgId);
    return { quote: view ? toVendorClientQuote(view) : null };
  };

  /**
   * Read a workbook's For Customer table into a document for the vendor to review. Parses only:
   * nothing is stored, and the vendor saves what it accepts with a PUT. The parse runs on its own
   * thread under the import runner's limits: 422 for a workbook it cannot read or that outruns
   * them, 429 while the process is already importing one.
   */
  const importForVendor = async (
    actor: ClientQuoteActor,
    workbook: ClientQuoteWorkbook,
  ): Promise<ClientQuoteImport> => {
    await resolveProject(actor);
    const started = Date.now();
    const imported = await imports.run(workbook, log);
    log.info(
      {
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        bytes: workbook.buffer.length,
        sheetName: imported.data.source?.sheetName,
        columns: imported.data.columns.length,
        rows: imported.data.rows.length,
        nre: imported.data.nre.length,
        warnings: imported.warnings.length,
        ms: Date.now() - started,
      },
      'box build client quote workbook parsed',
    );
    return imported;
  };

  /**
   * Store the working copy whole: create it at revision 1 (after a delete, at the revision after
   * the last one the org's deleted quote reached), or replace it as revision + 1. Either way it is
   * a draft, and a replace clears the approval, since what was approved is no longer what is
   * stored. With `expectedRevision`, only from that revision (409
   * BOXBUILD_CLIENT_QUOTE_STALE with the stored one in `details.revision`, null when the quote is
   * gone), so a save cannot overwrite one it never saw. The published copy is left as it is;
   * `hasUnpublishedChanges` then says the customer is behind.
   */
  const saveForVendor = async (
    actor: ClientQuoteActor,
    input: SaveClientQuoteInput,
  ): Promise<{ created: boolean; quote: VendorClientQuote }> => {
    await resolveProject(actor);

    const saved = await db.transaction(async (tx) => {
      const clientQuotes = createBoxBuildClientQuoteRepository(tx);
      let current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);

      if (!current) {
        if (input.expectedRevision !== undefined) throw staleQuote(null);
        const now = new Date();
        // After a delete the revisions carry on: an owner still holding an old revision number
        // cannot approve or publish a table that only reuses it.
        const revision =
          (await clientQuotes.lastRevision(actor.projectId, actor.vendorOrgId)) + 1;
        const created = await clientQuotes.insertQuote({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          title: input.title,
          stage: 'draft',
          revision,
          data: input.data,
          updatedByMembershipId: actor.membershipId,
          createdAt: now,
          updatedAt: now,
        });
        if (created) {
          await clientQuotes.insertEvent(eventOf(created, 'saved', actor, 'created'));
          return { created: true, quote: await writtenQuote(clientQuotes, actor) };
        }
        // A concurrent first save committed between the lock and the insert. This save names
        // no revision it expects, so it replaces that one, as it would had it come a moment
        // later.
        current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);
        if (!current) throw staleQuote(null);
      }

      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== current.revision
      ) {
        throw staleQuote(current.revision);
      }
      const updated = await clientQuotes.saveQuote(current.id, {
        title: input.title,
        stage: 'draft',
        revision: current.revision + 1,
        data: input.data,
        approvedRevision: null,
        approvedByMembershipId: null,
        approvedAt: null,
        updatedByMembershipId: actor.membershipId,
        updatedAt: new Date(),
      });
      // The row is locked, so it cannot have gone; this only narrows the type.
      if (!updated) throw quoteNotFound();
      await clientQuotes.insertEvent(
        eventOf(
          updated,
          'saved',
          actor,
          current.approvedRevision === null
            ? null
            : `cleared the approval of revision ${current.approvedRevision}`,
        ),
      );
      return { created: false, quote: await writtenQuote(clientQuotes, actor) };
    });

    log.info(
      {
        quoteId: saved.quote.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: saved.quote.revision,
        columns: input.data.columns.length,
        rows: input.data.rows.length,
        nre: input.data.nre.length,
      },
      saved.created ? 'box build client quote created' : 'box build client quote saved',
    );
    return saved;
  };

  /**
   * Approve the working copy at `expectedRevision`, which must be the current revision (409
   * BOXBUILD_CLIENT_QUOTE_STALE otherwise). Approving an approved revision again re-stamps who and
   * when. Anyone who may build the quote may approve it; publishing it is the owner's decision.
   */
  const approveForVendor = async (
    actor: ClientQuoteActor,
    input: ClientQuoteRevisionInput,
  ): Promise<VendorClientQuote> => {
    await resolveProject(actor);
    const approved = await db.transaction(async (tx) => {
      const clientQuotes = createBoxBuildClientQuoteRepository(tx);
      const current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);
      if (!current) throw quoteNotFound();
      if (input.expectedRevision !== current.revision) throw staleQuote(current.revision);
      const updated = await clientQuotes.approveQuote(current.id, {
        approvedAt: new Date(),
        approvedByMembershipId: actor.membershipId,
      });
      if (!updated) throw quoteNotFound();
      await clientQuotes.insertEvent(eventOf(updated, 'approved', actor));
      return writtenQuote(clientQuotes, actor);
    });

    log.info(
      {
        quoteId: approved.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: approved.revision,
      },
      'box build client quote approved',
    );
    return approved;
  };

  /**
   * Publish the working copy to the customer: the published copy becomes this revision, replacing
   * any earlier one; publishing the revision already published just re-dates it. Only the
   * revision the owner reviewed (`expectedRevision`, else 409 BOXBUILD_CLIENT_QUOTE_STALE), and
   * only once that revision is approved (else 409 BOXBUILD_CLIENT_QUOTE_NOT_APPROVED). Owners
   * only — enforced on the route, as forwarding a quote is.
   */
  const publishForVendor = async (
    actor: ClientQuoteActor,
    input: ClientQuoteRevisionInput,
  ): Promise<VendorClientQuote> => {
    await resolveProject(actor);
    const outcome = await db.transaction(async (tx) => {
      const clientQuotes = createBoxBuildClientQuoteRepository(tx);
      const current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);
      if (!current) throw quoteNotFound();
      if (input.expectedRevision !== current.revision) throw staleQuote(current.revision);
      // A save drops the stage to draft and clears the approval, so the two agree; both are
      // checked so the rule holds even if they ever did not.
      if (current.stage !== 'approved' || current.approvedRevision !== current.revision) {
        throw createError(
          409,
          `Revision ${current.revision} of the client quote is not approved; approve it before publishing it`,
          {
            code: 'BOXBUILD_CLIENT_QUOTE_NOT_APPROVED',
            details: {
              stage: current.stage,
              revision: current.revision,
              approvedRevision: current.approvedRevision,
            },
          },
        );
      }
      const published = await clientQuotes.publishQuote(current.id, {
        publishedAt: new Date(),
        publishedByMembershipId: actor.membershipId,
      });
      if (!published) throw quoteNotFound();
      await clientQuotes.insertEvent(
        eventOf(
          published,
          'published',
          actor,
          current.publishedRevision === null
            ? null
            : `replaced revision ${current.publishedRevision}`,
        ),
      );
      return {
        previousPublishedRevision: current.publishedRevision,
        quote: await writtenQuote(clientQuotes, actor),
      };
    });

    log.info(
      {
        quoteId: outcome.quote.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: outcome.quote.revision,
        previousPublishedRevision: outcome.previousPublishedRevision,
      },
      'box build client quote published',
    );
    return outcome.quote;
  };

  /**
   * Take the published copy back: the customer no longer sees this vendor's quote at all. The
   * working copy and its approval stay. 409 BOXBUILD_CLIENT_QUOTE_NOT_PUBLISHED when nothing is
   * published — someone else withdrew it first, and the caller's view is out of date. Owners only,
   * as publishing is. Open after the relationship has ended (`resolveRetractableProject`).
   */
  const withdrawForVendor = async (
    actor: ClientQuoteActor,
  ): Promise<VendorClientQuote> => {
    const relationshipActive = await resolveRetractableProject(actor);
    const outcome = await db.transaction(async (tx) => {
      const clientQuotes = createBoxBuildClientQuoteRepository(tx);
      const current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);
      if (!current) throw quoteNotFound();
      if (current.publishedRevision === null) {
        throw createError(409, 'This client quote is not published to the customer', {
          code: 'BOXBUILD_CLIENT_QUOTE_NOT_PUBLISHED',
        });
      }
      const withdrawn = await clientQuotes.withdrawQuote(current.id);
      if (!withdrawn) throw quoteNotFound();
      await clientQuotes.insertEvent(
        eventOf(withdrawn, 'withdrawn', actor, `revision ${current.publishedRevision}`),
      );
      return {
        publishedRevision: current.publishedRevision,
        quote: await writtenQuote(clientQuotes, actor),
      };
    });

    log.info(
      {
        quoteId: outcome.quote.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        publishedRevision: outcome.publishedRevision,
        relationshipActive,
      },
      'box build client quote withdrawn',
    );
    return outcome.quote;
  };

  /**
   * Delete the org's quote — refused while it is published (409 BOXBUILD_CLIENT_QUOTE_PUBLISHED):
   * the customer is reading that copy, and taking it away is the owner's withdraw, which a delete
   * must not do on a weaker permission. The `deleted` event outlives the row. Open after the
   * relationship has ended (`resolveRetractableProject`).
   */
  const deleteForVendor = async (actor: ClientQuoteActor): Promise<void> => {
    const relationshipActive = await resolveRetractableProject(actor);
    const deleted = await db.transaction(async (tx) => {
      const clientQuotes = createBoxBuildClientQuoteRepository(tx);
      const current = await clientQuotes.lockQuote(actor.projectId, actor.vendorOrgId);
      if (!current) throw quoteNotFound();
      if (current.publishedRevision !== null) {
        throw createError(
          409,
          'This client quote is published to the customer; withdraw it before deleting it',
          {
            code: 'BOXBUILD_CLIENT_QUOTE_PUBLISHED',
            details: { publishedRevision: current.publishedRevision },
          },
        );
      }
      await clientQuotes.insertEvent(eventOf(current, 'deleted', actor, current.title));
      await clientQuotes.deleteQuote(current.id);
      return current;
    });

    log.info(
      {
        quoteId: deleted.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: deleted.revision,
        relationshipActive,
      },
      'box build client quote deleted',
    );
  };

  /**
   * The customer's read: every vendor's PUBLISHED quote on the customer's own project, newest
   * publish first. 404 for another org's project or one of another kind. Built from the published
   * columns alone, so no working copy and nothing saved since a publish can reach the customer.
   */
  const listPublishedForCustomer = async (ctx: {
    customerOrgId: string;
    projectId: string;
  }): Promise<CustomerClientQuoteList> => {
    const project = await projects.findProject(ctx.customerOrgId, ctx.projectId);
    if (!project) throw createError(404, 'Box build project not found');
    const rows = await repo.listPublished(ctx.customerOrgId, ctx.projectId);
    log.debug(
      { projectId: ctx.projectId, published: rows.length },
      'published client quotes read by the customer',
    );
    return { quotes: rows.map(toCustomerClientQuote) };
  };

  return {
    getForVendor,
    importForVendor,
    saveForVendor,
    approveForVendor,
    publishForVendor,
    withdrawForVendor,
    deleteForVendor,
    listPublishedForCustomer,
  };
};

export type BoxBuildClientQuoteService = ReturnType<
  typeof createBoxBuildClientQuoteService
>;
