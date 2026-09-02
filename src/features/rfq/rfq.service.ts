import createError from 'http-errors';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { RfqRepository } from './rfq.repository.js';
import { toRfqInboxItem, toRfqRecipient } from './rfq.dto.js';
import type {
  RfqInbox,
  RfqInboxQuery,
  RfqRecipientList,
  SendRfqInput,
} from './rfq.schema.js';

/**
 * RFQ-share business logic. Factory + DI (no classes). Two responsibilities:
 *   - the CUSTOMER side: share a project with vendors, and read who it's shared with;
 *   - the shared GATE (`resolveInvitedVendor`) the fab/assembly quote services call to decide
 *     whether a vendor may act on a project.
 */
export const createRfqService = (deps: { repo: RfqRepository }) => {
  const { repo } = deps;

  /**
   * Share a project's RFQ with one or more of the caller's vendors. All-or-nothing: every target
   * must be an ELIGIBLE vendor (active relationship AND platform-verified KYC) and NOT already a
   * recipient of this project — otherwise the whole call is rejected, so a partial share never
   * happens. Returns the project's full recipient set.
   */
  const sendRfq = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    input: SendRfqInput,
  ): Promise<RfqRecipientList> => {
    // The project must be the caller's — a cross-org id is a 404, not a 403.
    const project = await repo.findProject(ctx.orgId, projectId);
    if (!project) {
      throw createError(404, 'Project not found');
    }

    // Once the customer has accepted a quote the RFQ is closed — no new vendors can be added
    // to a decided project. Released only by the customer clearing their acceptance.
    if (await repo.hasAcceptedQuote(projectId, project.type)) {
      throw createError(
        409,
        'This project already has an accepted quote; its RFQ is closed',
        { code: 'RFQ_CLOSED' },
      );
    }

    // Dedupe first: the same vendor twice in one body is one share, not a conflict.
    const ids = [...new Set(input.vendorOrgIds)];
    const eligible = new Set(await repo.filterEligibleVendorIds(ctx.orgId, ids));
    const ineligible = ids.filter((id) => !eligible.has(id));
    if (ineligible.length > 0) {
      const message =
        ineligible.length === 1
          ? 'Vendor is not eligible for an RFQ (must be your active, platform-verified vendor)'
          : 'One or more vendors are not eligible for an RFQ (must be your active, platform-verified vendors)';

      throw createError(422, message, {
        code: 'RFQ_VENDOR_INELIGIBLE',
        ineligibleVendorOrgIds: ineligible,
      });
    }

    // Already shared with any of these vendors? Re-sharing is a no-op that would confuse the
    // client, so surface it as a conflict listing the offenders rather than silently absorbing it.
    const alreadyShared = await repo.findExistingRecipientIds(projectId, ids);
    if (alreadyShared.length > 0) {
      const message =
        alreadyShared.length === 1
          ? "This project's RFQ is already shared with this vendor"
          : "This project's RFQ is already shared with one or more of these vendors";
      throw createError(409, message, {
        code: 'RFQ_ALREADY_SHARED',
        alreadySharedVendorOrgIds: alreadyShared,
      });
    }

    await repo.upsertRecipients(
      ids.map((vendorOrgId) => ({
        projectId,
        orgId: ctx.orgId,
        vendorOrgId,
        invitedByMembershipId: ctx.membershipId,
      })),
    );

    const rows = await repo.listRecipientsByProject(ctx.orgId, projectId);
    return { recipients: rows.map(toRfqRecipient) };
  };

  /** The project's RFQ recipient set (customer-scoped) — who it's been shared with and where
   *  each vendor stands. 404 if the project isn't the caller's. */
  const listRecipients = async (
    orgId: string,
    projectId: string,
  ): Promise<RfqRecipientList> => {
    if (!(await repo.findProject(orgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    const rows = await repo.listRecipientsByProject(orgId, projectId);
    return { recipients: rows.map(toRfqRecipient) };
  };

  /**
   * The vendor GATE: may `vendorOrgId` act on `projectId`, and if so, whose project is it?
   * Two live checks — the project was SHARED with this vendor (a recipient row), AND the
   * customer<->vendor relationship is still active (a share can outlive the relationship).
   * Returns the customer org id on success; a missing share is a 404 (don't confirm the
   * project exists to a vendor it wasn't shared with), a dead relationship a 403.
   */
  const resolveInvitedVendor = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<string> => {
    const recipient = await repo.findRecipient(projectId, vendorOrgId);
    if (!recipient) throw createError(404, 'Project not found');
    if (!(await repo.isActiveVendor(recipient.orgId, vendorOrgId))) {
      throw createError(403, 'This project is no longer shared with your organization', {
        code: 'RFQ_ACCESS_REVOKED',
      });
    }
    return recipient.orgId;
  };

  /**
   * The same two checks as `resolveInvitedVendor`, but REPORTED rather than enforced: a vendor
   * never shared the project still gets a 404, while a dead relationship comes back as
   * `writable: false` instead of a 403.
   *
   * The split exists because a severed relationship must not erase what was already said. Chat
   * reads history through this and keeps showing it read-only; chat WRITES still go through
   * `resolveInvitedVendor`, which throws. Both are built from the same two repository calls, so
   * "shared with me" and "still active" are decided in one place whichever way the caller needs
   * the answer.
   */
  const resolveSharedVendorRead = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{ customerOrgId: string; writable: boolean }> => {
    const recipient = await repo.findRecipient(projectId, vendorOrgId);
    if (!recipient) throw createError(404, 'Project not found');
    return {
      customerOrgId: recipient.orgId,
      writable: await repo.isActiveVendor(recipient.orgId, vendorOrgId),
    };
  };

  /**
   * Is THIS vendor still sitting at `pending` on the project — shared, but nothing quoted yet?
   * A missing recipient row counts as pending too: no share at all is, if anything, less far
   * along than one that hasn't been quoted.
   *
   * Written as the negative deliberately. The callers want "has anything happened yet", and
   * asking that as `!isPending` survives a fourth status being added later — enumerating the
   * allowed values instead (`submitted || accepted`) would silently exclude any new one until
   * someone remembered to widen it here.
   *
   * Chat-specific: the customer<->vendor thread requires `!isPending` before it can be WRITTEN
   * to (read history is unaffected — see chat.service.ts). Deliberately its own function rather
   * than folded into `resolveSharedVendorRead`: that function is shared with assembly/fab/po-pi,
   * which must let a vendor act while still `pending` — a vendor can't submit a quote if quoting
   * required one to already exist.
   */
  const isPending = async (projectId: string, vendorOrgId: string): Promise<boolean> => {
    const recipient = await repo.findRecipient(projectId, vendorOrgId);
    return !recipient || recipient.status === 'pending';
  };

  /**
   * The view gate for a vendor opening a shared project: run `resolveInvitedVendor`, then
   * resolve the project's owning customer + kind so the caller can dispatch to the right
   * detail fetcher. Returns `{ customerOrgId, type }`; the same 404/403 as the gate.
   */
  const resolveSharedProject = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{ customerOrgId: string; type: ProjectType }> => {
    const customerOrgId = await resolveInvitedVendor(projectId, vendorOrgId);
    // The recipient row FK-guarantees the project exists under this customer.
    const project = await repo.findProject(customerOrgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return { customerOrgId, type: project.type };
  };

  /**
   * The VENDOR's RFQ inbox: a page of projects shared with this vendor, filterable by
   * `status` (pending/submitted; omit for all) and `search`, newest share first. Purely the
   * vendor's own recipient rows — no cross-vendor visibility.
   */
  const listInbox = async (
    vendorOrgId: string,
    query: RfqInboxQuery,
  ): Promise<RfqInbox> => {
    const { rows, total } = await repo.listInboxForVendor(vendorOrgId, {
      status: query.status,
      search: query.search || undefined, // '' (trimmed empty) is no filter
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: rows.map(toRfqInboxItem),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /**
   * Mark this vendor as having SUBMITTED its quote — flips the inbox status to `submitted`.
   * Called by the quote features when the vendor org FORWARDS an offer to the client (the org's
   * decision to submit, not a team member drafting one). Idempotent.
   */
  const markSubmitted = (projectId: string, vendorOrgId: string): Promise<void> =>
    repo.setRecipientStatus(projectId, vendorOrgId, 'submitted');

  /**
   * Revert this vendor's status to `pending` — used when the org UN-forwards (withdraws) its
   * offer from the client, so the recipient no longer reads as submitted. Idempotent.
   */
  const markPending = (projectId: string, vendorOrgId: string): Promise<void> =>
    repo.setRecipientStatus(projectId, vendorOrgId, 'pending');

  return {
    sendRfq,
    listRecipients,
    resolveInvitedVendor,
    resolveSharedVendorRead,
    isPending,
    resolveSharedProject,
    listInbox,
    markSubmitted,
    markPending,
  };
};

export type RfqService = ReturnType<typeof createRfqService>;
