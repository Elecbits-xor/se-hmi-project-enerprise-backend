import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import {
  DEFAULT_RFQ_RECIPIENT_SLUGS,
  type ProjectType,
  type RfqRecipientStatus,
} from '../../shared/constants/constants.js';
import { sendEmail } from '../../shared/email.js';
import { toRfqInboxItem, toRfqRecipient } from './rfq.dto.js';
import { rfqReceivedEmail, rfqSentEmail } from './rfq.emails.js';
import type { RfqRecipientWithOrgRow, RfqRepository } from './rfq.repository.js';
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
   * happens. Returns the project's full recipient set. Emails the sender, their org's owner and
   * each invited vendor's owner (best-effort — see `notifyRfqSent`).
   *
   * `membershipId` is null for the automatic share elecbits makes when it sources a project,
   * which no person sent — so there is no sender to notify on that path.
   */
  const sendRfq = async (
    ctx: { orgId: string; membershipId: string | null },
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
    // Only a person's share is announced. `membershipId` is null for the automatic share
    // elecbits makes when it sources fabrication or assembly, and there is nobody to tell:
    // no human sent it, and the sourcing vendor is priced by API or rate card within the
    // same request. Mailing on every project create would be noise, which is the same call
    // `notifyRfqSent` already documents for the automatic shares that never reach here.
    if (ctx.membershipId) {
      await notifyRfqSent(
        { orgId: ctx.orgId, membershipId: ctx.membershipId },
        projectId,
        ids,
        rows,
      );
    }
    return { recipients: rows.map(toRfqRecipient) };
  };

  /**
   * Email an RFQ share: the sender and their org's owner get a record of what went to whom; each
   * newly invited vendor org's owner is told a customer wants a quote.
   *
   * Best-effort, like the partner-invite mail: the share is already written, so a lookup or SES
   * failure is logged and swallowed rather than failing a request whose real work succeeded.
   * Only this explicit customer send emails — the automatic shares on project create do not.
   */
  const notifyRfqSent = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    vendorOrgIds: string[],
    rows: RfqRecipientWithOrgRow[],
  ): Promise<void> => {
    try {
      const [projectName, customerName, sender, customerOwners, vendorOwners] =
        await Promise.all([
          repo.findProjectName(projectId),
          repo.findOrgName(ctx.orgId),
          repo.findMemberContact(ctx.membershipId),
          repo.findOwnerContacts([ctx.orgId], 'customer'),
          repo.findOwnerContacts(vendorOrgIds, 'vendor'),
        ]);
      const project = projectName ?? 'Untitled project';
      const customer = customerName ?? 'A customer';
      const invited = new Set(vendorOrgIds);
      const vendorNames = rows
        .filter((r) => invited.has(r.vendorOrgId))
        .map((r) => r.vendorName);

      // The sender is often the owner too — one mail per address, not two.
      const customerEmails = [
        ...new Map(
          [sender?.email, ...customerOwners.map((o) => o.email)]
            .filter((e): e is string => !!e)
            .map((e) => [e.toLowerCase(), e]),
        ).values(),
      ];
      const senderName = sender?.fullName || sender?.email || customer;

      const messages = [
        ...customerEmails.map((to) =>
          rfqSentEmail(to, { senderName, projectName: project, vendorNames }),
        ),
        ...vendorOwners.map((o) =>
          rfqReceivedEmail(o.email, { customerName: customer, projectName: project }),
        ),
      ];
      const results = await Promise.allSettled(messages.map((m) => sendEmail(m)));
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          logger.warn(
            { err: r.reason, projectId, to: messages[i].to },
            'rfq notification email failed',
          );
        }
      });

      // A vendor org with no active owner gets no mail — worth seeing, since nobody there knows.
      const notifiedVendors = new Set(vendorOwners.map((o) => o.orgId));
      const unnotifiedVendorOrgIds = vendorOrgIds.filter(
        (id) => !notifiedVendors.has(id),
      );
      logger.info(
        {
          projectId,
          orgId: ctx.orgId,
          sent: results.filter((r) => r.status === 'fulfilled').length,
          failed: results.filter((r) => r.status === 'rejected').length,
          ...(unnotifiedVendorOrgIds.length > 0 && { unnotifiedVendorOrgIds }),
        },
        'rfq notification emails dispatched',
      );
    } catch (err) {
      logger.warn({ err, projectId, orgId: ctx.orgId }, 'rfq notification lookup failed');
    }
  };

  /**
   * Withdraw a project's RFQ from one vendor, while that vendor has not quoted yet. Returns the
   * project's recipient set as it now stands, as a send does.
   */
  const unsendRfq = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    vendorOrgId: string,
  ): Promise<RfqRecipientList> => {
    // The project must be the caller's — a cross-org id is a 404, as on send.
    const project = await repo.findProject(ctx.orgId, projectId);
    if (!project) throw createError(404, 'Project not found');

    const result = await repo.removeRecipient({
      orgId: ctx.orgId,
      projectId,
      vendorOrgId,
      defaultSlugs: DEFAULT_RFQ_RECIPIENT_SLUGS,
    });
    if (result.outcome === 'not_found') {
      throw createError(404, "This project's RFQ was not sent to this vendor", {
        code: 'RFQ_NOT_SHARED',
      });
    }
    if (result.outcome === 'default_recipient') {
      throw createError(409, 'The RFQ cannot be withdrawn from a default vendor', {
        code: 'RFQ_DEFAULT_RECIPIENT',
      });
    }
    if (result.outcome === 'not_pending') {
      throw createError(
        409,
        'The RFQ can only be withdrawn before the vendor has submitted a quote',
        { code: 'RFQ_NOT_PENDING', status: result.status },
      );
    }

    logger.info(
      { projectId, orgId: ctx.orgId, vendorOrgId, revokedShares: result.revokedShares },
      'rfq withdrawn from vendor',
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
  // The gate itself, returning the recipient row it read — this vendor's share of the project.
  const gateRecipient = async (projectId: string, vendorOrgId: string) => {
    const recipient = await repo.findRecipient(projectId, vendorOrgId);
    if (!recipient) throw createError(404, 'Project not found');
    if (!(await repo.isActiveVendor(recipient.orgId, vendorOrgId))) {
      throw createError(403, 'This project is no longer shared with your organization', {
        code: 'RFQ_ACCESS_REVOKED',
      });
    }
    return recipient;
  };

  const resolveInvitedVendor = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<string> => (await gateRecipient(projectId, vendorOrgId)).orgId;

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
   * The view gate for a vendor opening a shared project: run the invited-vendor gate, then
   * resolve the project's owning customer + kind so the caller can dispatch to the right detail
   * fetcher. Also returns where this vendor stands on it — its RFQ status and when it was shared —
   * read off the same recipient row the gate checked. The same 404/403 as the gate.
   */
  const resolveSharedProject = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{
    customerOrgId: string;
    type: ProjectType;
    rfq: { status: RfqRecipientStatus; sharedAt: Date };
  }> => {
    const recipient = await gateRecipient(projectId, vendorOrgId);
    const customerOrgId = recipient.orgId;
    // The recipient row FK-guarantees the project exists under this customer.
    const project = await repo.findProject(customerOrgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return {
      customerOrgId,
      type: project.type,
      rfq: { status: recipient.status, sharedAt: recipient.createdAt },
    };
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
      type: query.type,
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
    unsendRfq,
    listRecipients,
    resolveInvitedVendor,
    resolveSharedVendorRead,
    resolveSharedProject,
    listInbox,
    markSubmitted,
    markPending,
  };
};

export type RfqService = ReturnType<typeof createRfqService>;
