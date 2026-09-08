import createError from 'http-errors';
import type { PortalType } from '../../shared/constants/constants.js';
import type { DocumentsRepository } from './documents.repository.js';

/**
 * The share gate — "may this org reach this project, and who may it share with".
 *
 * Until now nothing needed to ask the first half. `documents` carried a composite FK pairing
 * the project with the org that owned it, so the DATABASE refused a row naming anyone else's
 * project and the question never reached a service. Dropping that FK is what lets an
 * RFQ-shared vendor and platform staff attach files (docs/26) — and it moves this one check,
 * and only this one, out of Postgres and into here. Everything else the old constraint
 * guaranteed is still enforced by `document_shares_document_fk`: you cannot share a file you
 * do not own.
 *
 * It cannot go back into the schema. The vendor branch would have to reference
 * `uq_rfq_recipients_project_vendor` and the customer branch `projects(id, org_id)`, and one
 * column pair cannot point at both; foreign keys cannot be partial either. So this is a
 * service check by necessity, which is why it lives in a module of its own with one caller
 * per path rather than being inlined and forgotten in several.
 */

/** Who is acting, resolved server-side from the membership — never from the request body. */
export type ShareActor = {
  orgId: string;
  portalType: PortalType;
};

/**
 * One validated audience: the org that will see the file and the face it sees it through.
 *
 * The portal is DERIVED, never taken from the client. On a given project an org is either
 * the customer who owns it or a vendor holding its RFQ — it cannot be both, since a customer
 * cannot send an RFQ to itself — so the face follows from which one it is. Deriving it means
 * a two-faced company cannot be handed a file on the wrong side of itself, and there is no
 * field for a caller to get wrong.
 */
export type ResolvedAudience = {
  orgId: string;
  portalType: PortalType;
};

/**
 * Everything about a project that both the read gate and the audience rule need, fetched
 * once. Holding the RFQ set rather than asking "is this org a recipient" per org is what
 * keeps a five-vendor share at two queries instead of six.
 */
export type ProjectContext = {
  customerOrgId: string;
  recipientOrgIds: ReadonlySet<string>;
};

/** Narrowed to the reads it performs, derived from the repository's own type so it cannot drift. */
type AccessRepository = Pick<
  DocumentsRepository,
  'findProjectOwnerOrgId' | 'findRfqRecipientOrgIds'
>;

export const createDocumentAccess = (deps: { repo: AccessRepository }) => {
  const { repo } = deps;

  /**
   * Throws unless `actor` may reach `projectId` at all, and returns what the project is:
   *
   *   customer — owns it outright.
   *   vendor   — holds an `rfq_recipients` row for it. That table is already the cross-org
   *              access seam for reading the project and quoting on it, so reusing it means
   *              file access cannot drift from RFQ access; there is no second list to keep.
   *   platform — always allowed. Staff act across orgs by definition; the record of what they
   *              did is the log and the share row itself.
   *
   * 404, never 403: an org with no business on this project should not be able to learn that
   * it exists from the shape of an error.
   *
   * This is also the gate for READING a project's file room (§4) — the same three branches
   * decide who may look, so there is one answer to "may this org reach this project" rather
   * than a read copy that can drift from the write copy.
   */
  const assertCanAccessProject = async (
    actor: ShareActor,
    projectId: string,
  ): Promise<ProjectContext> => {
    const [customerOrgId, recipientOrgIds] = await Promise.all([
      repo.findProjectOwnerOrgId(projectId),
      repo.findRfqRecipientOrgIds(projectId),
    ]);
    if (!customerOrgId) throw createError(404, 'Project not found');

    const allowed =
      actor.portalType === 'platform' ||
      (actor.portalType === 'customer' && actor.orgId === customerOrgId) ||
      (actor.portalType === 'vendor' && recipientOrgIds.has(actor.orgId));
    if (!allowed) throw createError(404, 'Project not found');

    return { customerOrgId, recipientOrgIds };
  };

  /**
   * Validates who a file may be shared with and derives each audience's face (docs/26 D3, D5).
   *
   *   customer sharer — itself, or any org currently on the RFQ.
   *   vendor sharer   — itself, or the customer. Vendor-to-vendor is refused here, which is
   *                     the half of the guarantee the schema cannot give: the per-audience key
   *                     (§2.1) makes a competing vendor's file unreachable on READ, and this
   *                     refuses to write the row that would make it reachable.
   *   platform sharer — the customer, or any current recipient. Platform is never itself an
   *                     audience (D6); staff read god-mode.
   *
   * Naming oneself is not a special case — it is how a file reaches a project at all, since
   * with no `documents.project_id` left the uploader's own self-share is the only link (§2.2).
   *
   * Pure and synchronous: `ctx` already carries the RFQ set, so this is set membership.
   */
  const resolveAudiences = (
    actor: ShareActor,
    ctx: ProjectContext,
    audienceOrgIds: readonly string[],
  ): ResolvedAudience[] => {
    const wanted = [...new Set(audienceOrgIds)];
    if (wanted.length === 0) throw createError(400, 'At least one audience is required');

    return wanted.map((orgId) => {
      if (orgId === ctx.customerOrgId) return { orgId, portalType: 'customer' };
      if (actor.portalType === 'vendor' && orgId !== actor.orgId) {
        throw createError(403, 'A vendor can only share with the project owner');
      }
      if (!ctx.recipientOrgIds.has(orgId)) {
        throw createError(404, 'Audience is not on this project');
      }
      return { orgId, portalType: 'vendor' };
    });
  };

  /**
   * The whole write gate in one call. Both halves must run, and in this order — the audience
   * rule reads the context the access check produces — so no caller assembles them by hand
   * and none can accidentally skip the first.
   */
  const prepareShare = async (
    actor: ShareActor,
    projectId: string,
    audienceOrgIds: readonly string[],
  ): Promise<{ customerOrgId: string; audiences: ResolvedAudience[] }> => {
    const ctx = await assertCanAccessProject(actor, projectId);
    return {
      customerOrgId: ctx.customerOrgId,
      audiences: resolveAudiences(actor, ctx, audienceOrgIds),
    };
  };

  return { assertCanAccessProject, prepareShare };
};

export type DocumentAccess = ReturnType<typeof createDocumentAccess>;
