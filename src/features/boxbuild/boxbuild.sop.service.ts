import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { BoxBuildAssemblySopEventKind } from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';
import { toCustomerAssemblySop, toVendorAssemblySop } from './boxbuild.sop.dto.js';
import {
  createBoxBuildSopRepository,
  type AssemblySopHeader,
  type BoxBuildSopRepository,
  type NewAssemblySopEvent,
} from './boxbuild.sop.repository.js';
import type {
  CustomerAssemblySopList,
  IssueAssemblySopInput,
  SaveAssemblySopInput,
  VendorAssemblySop,
  VendorAssemblySopResponse,
} from './boxbuild.sop.schema.js';

/** Who is acting on which project — what every vendor SOP call needs. */
export interface SopActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

const sopNotFound = () =>
  createError(404, 'Your organization has no assembly SOP on this project', {
    code: 'BOXBUILD_SOP_NOT_FOUND',
  });

/** `revision` is the one stored now, null when there is no SOP any more. */
const staleSop = (revision: number | null) =>
  createError(409, 'The assembly SOP changed since it was loaded; reload it', {
    code: 'BOXBUILD_SOP_STALE',
    details: { revision },
  });

/**
 * Box build assembly SOPs: the manufacturing SOP a vendor writes for a customer's box build, one
 * per (project, vendor org), and the copy of it the vendor issues to the customer. Functions + DI.
 *
 * Every vendor entry point sits behind the quote routes' gate — the RFQ share
 * (`resolveQuotingProject`: a project never shared with the vendor is a 404, a revoked
 * relationship a 403) — but not behind submitted requirements: an SOP can be drafted while the
 * spec is still being written. The one exception is taking the SOP back (withdraw, delete), which
 * stays open once the relationship has ended. Every read and write is then scoped by the caller's
 * VENDOR org.
 *
 * The customer reads issued copies only. Issuing copies the working copy across, withdrawing
 * clears it, and a save never touches it, so what the customer sees changes only when the vendor
 * says so. Every write is one transaction that locks the SOP row first, checks the state it just
 * read, and writes the change with its `boxbuild_assembly_sop_events` row. `db` is a dependency
 * for that reason, as in the costing service.
 */
export const createBoxBuildSopService = (deps: {
  db: DbClient;
  repo: BoxBuildSopRepository;
  /** The project read behind both gates: the RFQ share's and the customer's ownership. */
  quotes: Pick<BoxBuildQuotesRepository, 'findProject'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead'>;
  log: Logger;
}) => {
  const { db, repo, quotes, rfq, log } = deps;

  const resolveProject = (actor: SopActor) =>
    resolveQuotingProject({ rfq, repo: quotes }, actor.projectId, actor.vendorOrgId);

  /**
   * The gate for taking the SOP back — withdraw and delete. The project must have been shared
   * with this vendor (404 otherwise), but the relationship may since have ended: the SOP is the
   * vendor's own process know-how, and a vendor whose access was revoked must still be able to
   * pull it back from the customer and delete it. Nothing else of the project opens to it.
   * Returns whether the relationship is still active, for the log.
   */
  const resolveRetractableProject = async (actor: SopActor): Promise<boolean> => {
    const { customerOrgId, writable } = await rfq.resolveSharedVendorRead(
      actor.projectId,
      actor.vendorOrgId,
    );
    if (!(await quotes.findProject(customerOrgId, actor.projectId))) {
      throw createError(404, 'Box build project not found');
    }
    return writable;
  };

  /**
   * The SOP as this transaction left it, read on the transaction itself while the row is still
   * locked — what every write returns. A read after commit could hand the client a later save's
   * revision as if it were its own, and its next save would then overwrite that one unseen.
   */
  const writtenSop = async (
    sops: BoxBuildSopRepository,
    actor: SopActor,
  ): Promise<VendorAssemblySop> => {
    const view = await sops.findSop(actor.projectId, actor.vendorOrgId);
    if (!view) throw sopNotFound();
    return toVendorAssemblySop(view);
  };

  const eventOf = (
    sop: Pick<AssemblySopHeader, 'id' | 'projectId' | 'vendorOrgId' | 'revision'>,
    kind: BoxBuildAssemblySopEventKind,
    actor: SopActor,
    payload: Record<string, unknown> | null = null,
  ): NewAssemblySopEvent => ({
    sopId: sop.id,
    projectId: sop.projectId,
    vendorOrgId: sop.vendorOrgId,
    actorMembershipId: actor.membershipId,
    kind,
    revision: sop.revision,
    payload,
  });

  /** The org's SOP on the project with its working copy, or null when it has none yet. */
  const getForVendor = async (actor: SopActor): Promise<VendorAssemblySopResponse> => {
    await resolveProject(actor);
    const view = await repo.findSop(actor.projectId, actor.vendorOrgId);
    return { sop: view ? toVendorAssemblySop(view) : null };
  };

  /**
   * Store the working copy whole: create it at revision 1, or replace it as revision + 1. With
   * `expectedRevision`, only from that revision (409 BOXBUILD_SOP_STALE with the stored one in
   * `details.revision`, null when the SOP is gone), so a save cannot overwrite one it never saw.
   * The issued copy is left as it is; `hasUnissuedChanges` then says the customer is behind.
   */
  const saveForVendor = async (
    actor: SopActor,
    input: SaveAssemblySopInput,
  ): Promise<{ created: boolean; sop: VendorAssemblySop }> => {
    await resolveProject(actor);
    const docCode = input.data.document.code;

    const saved = await db.transaction(async (tx) => {
      const sops = createBoxBuildSopRepository(tx);
      let current = await sops.lockSop(actor.projectId, actor.vendorOrgId);

      if (!current) {
        if (input.expectedRevision !== undefined) throw staleSop(null);
        const now = new Date();
        const created = await sops.insertSop({
          projectId: actor.projectId,
          vendorOrgId: actor.vendorOrgId,
          title: input.title,
          docCode,
          revision: 1,
          data: input.data,
          createdByMembershipId: actor.membershipId,
          updatedByMembershipId: actor.membershipId,
          createdAt: now,
          updatedAt: now,
        });
        if (created) {
          await sops.insertEvent(
            eventOf(created, 'saved', actor, {
              created: true,
              title: input.title,
              docCode,
            }),
          );
          return { created: true, sop: await writtenSop(sops, actor) };
        }
        // A concurrent first save committed between the lock and the insert. This save names
        // no revision it expects, so it replaces that one, as it would had it come a moment
        // later.
        current = await sops.lockSop(actor.projectId, actor.vendorOrgId);
        if (!current) throw staleSop(null);
      }

      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== current.revision
      ) {
        throw staleSop(current.revision);
      }
      const updated = await sops.saveSop(current.id, {
        title: input.title,
        docCode,
        revision: current.revision + 1,
        data: input.data,
        updatedByMembershipId: actor.membershipId,
        updatedAt: new Date(),
      });
      // The row is locked, so it cannot have gone; this only narrows the type.
      if (!updated) throw sopNotFound();
      await sops.insertEvent(
        eventOf(updated, 'saved', actor, { created: false, title: input.title, docCode }),
      );
      return { created: false, sop: await writtenSop(sops, actor) };
    });

    log.info(
      {
        sopId: saved.sop.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: saved.sop.revision,
        docCode,
        steps: input.data.steps.length,
        photos: input.data.photos.length,
      },
      saved.created ? 'box build assembly sop created' : 'box build assembly sop saved',
    );
    return saved;
  };

  /**
   * Issue the working copy to the customer as it stands: the issued copy becomes this revision,
   * replacing any earlier one. Issuing the revision already issued just re-dates it. With
   * `expectedRevision`, only that revision: a save landing between the owner's review and the
   * issue is 409 BOXBUILD_SOP_STALE, not issued unseen. Owners only — enforced on the route, as
   * forwarding a quote is.
   */
  const issueForVendor = async (
    actor: SopActor,
    input: IssueAssemblySopInput,
  ): Promise<VendorAssemblySop> => {
    await resolveProject(actor);
    const outcome = await db.transaction(async (tx) => {
      const sops = createBoxBuildSopRepository(tx);
      const current = await sops.lockSop(actor.projectId, actor.vendorOrgId);
      if (!current) throw sopNotFound();
      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== current.revision
      ) {
        throw staleSop(current.revision);
      }
      const issued = await sops.issueSop(current.id, {
        issuedAt: new Date(),
        issuedByMembershipId: actor.membershipId,
      });
      if (!issued) throw sopNotFound();
      await sops.insertEvent(
        eventOf(issued, 'issued', actor, {
          previousIssuedRevision: current.issuedRevision,
          docCode: current.docCode,
        }),
      );
      return {
        previousIssuedRevision: current.issuedRevision,
        sop: await writtenSop(sops, actor),
      };
    });

    log.info(
      {
        sopId: outcome.sop.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: outcome.sop.revision,
        previousIssuedRevision: outcome.previousIssuedRevision,
      },
      'box build assembly sop issued',
    );
    return outcome.sop;
  };

  /**
   * Take the issued copy back: the customer no longer sees this vendor's SOP at all. The working
   * copy stays. 409 BOXBUILD_SOP_NOT_ISSUED when nothing is issued — someone else withdrew it
   * first, and the caller's view is out of date. Owners only, as issuing is. Open after the
   * relationship has ended (`resolveRetractableProject`).
   */
  const withdrawForVendor = async (actor: SopActor): Promise<VendorAssemblySop> => {
    const relationshipActive = await resolveRetractableProject(actor);
    const outcome = await db.transaction(async (tx) => {
      const sops = createBoxBuildSopRepository(tx);
      const current = await sops.lockSop(actor.projectId, actor.vendorOrgId);
      if (!current) throw sopNotFound();
      if (current.issuedRevision === null) {
        throw createError(409, 'This assembly SOP is not issued to the customer', {
          code: 'BOXBUILD_SOP_NOT_ISSUED',
        });
      }
      const withdrawn = await sops.withdrawSop(current.id);
      if (!withdrawn) throw sopNotFound();
      await sops.insertEvent(
        eventOf(withdrawn, 'withdrawn', actor, {
          issuedRevision: current.issuedRevision,
        }),
      );
      return {
        issuedRevision: current.issuedRevision,
        sop: await writtenSop(sops, actor),
      };
    });

    log.info(
      {
        sopId: outcome.sop.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        issuedRevision: outcome.issuedRevision,
        relationshipActive,
      },
      'box build assembly sop withdrawn',
    );
    return outcome.sop;
  };

  /**
   * Delete the org's SOP — refused while it is issued (409 BOXBUILD_SOP_ISSUED): the customer is
   * reading that copy, so it is withdrawn first, deliberately. The `deleted` event outlives it.
   * Open after the relationship has ended (`resolveRetractableProject`).
   */
  const deleteForVendor = async (actor: SopActor): Promise<void> => {
    const relationshipActive = await resolveRetractableProject(actor);
    const deleted = await db.transaction(async (tx) => {
      const sops = createBoxBuildSopRepository(tx);
      const current = await sops.lockSop(actor.projectId, actor.vendorOrgId);
      if (!current) throw sopNotFound();
      if (current.issuedRevision !== null) {
        throw createError(
          409,
          'This assembly SOP is issued to the customer; withdraw it before deleting it',
          {
            code: 'BOXBUILD_SOP_ISSUED',
            details: { issuedRevision: current.issuedRevision },
          },
        );
      }
      await sops.insertEvent(
        eventOf(current, 'deleted', actor, {
          title: current.title,
          docCode: current.docCode,
        }),
      );
      await sops.deleteSop(current.id);
      return current;
    });

    log.info(
      {
        sopId: deleted.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        revision: deleted.revision,
        relationshipActive,
      },
      'box build assembly sop deleted',
    );
  };

  /**
   * The customer's read: every vendor's ISSUED SOP on the customer's own project, newest issue
   * first. 404 for another org's project or one of another kind. Built from the issued columns
   * alone, so no working copy and nothing saved since an issue can reach the customer.
   */
  const listIssuedForCustomer = async (ctx: {
    customerOrgId: string;
    projectId: string;
  }): Promise<CustomerAssemblySopList> => {
    const project = await quotes.findProject(ctx.customerOrgId, ctx.projectId);
    if (!project) throw createError(404, 'Box build project not found');
    const rows = await repo.listIssued(ctx.customerOrgId, ctx.projectId);
    log.debug(
      { projectId: ctx.projectId, issued: rows.length },
      'issued assembly sops read by the customer',
    );
    return { sops: rows.map(toCustomerAssemblySop) };
  };

  return {
    getForVendor,
    saveForVendor,
    issueForVendor,
    withdrawForVendor,
    deleteForVendor,
    listIssuedForCustomer,
  };
};

export type BoxBuildSopService = ReturnType<typeof createBoxBuildSopService>;
