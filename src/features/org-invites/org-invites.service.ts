import createError from 'http-errors';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { sendEmail, type EmailMessage } from '../../shared/email.js';
import type { OrgInviteRole, PortalType } from '../../shared/constants/constants.js';
import type { OrgInviteRow } from '../../db/schema/index.js';
import {
  toEligibleOrg,
  toInboxInvite,
  toIncomingInvite,
  toInviteActionResult,
  toSentOrgInvite,
} from './org-invites.dto.js';
import type { OrgInvitesRepository } from './org-invites.repository.js';
import type {
  AcceptInviteInput,
  CreateOrgInviteInput,
  Inbox,
  IncomingInviteList,
  InviteActionResult,
  ListInviteQueueQuery,
  ListSentInvitesQuery,
  SentOrgInvite,
  SentOrgInviteList,
} from './org-invites.schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the invited side will BE in the resulting link, derived from the face the INVITER is
 * acting through: a customer invites a vendor, a vendor invites a customer. This is what lets
 * both trees share one controller — direction comes from the route table, so it can't be
 * spoofed and there's no branch inside a handler.
 *
 * Note this inverts, and the incoming (owner) side does NOT use it: an org invited *as a
 * vendor* queues on its own vendor tree, so there `invitee_role` equals the caller's face.
 *
 * The platform tree doesn't mount these routes; reaching here with it is our bug, not the
 * caller's, hence 500.
 */
export const inviteeRoleFor = (inviterPortal: PortalType): OrgInviteRole => {
  if (inviterPortal === 'customer') return 'vendor';
  if (inviterPortal === 'vendor') return 'customer';
  throw createError(500, 'Partner invites are not available on this portal');
};

/**
 * The face an org must hold to act on an invite addressed to it — the identity mapping, kept
 * as a named function so the *inversion* above is never applied here by accident.
 */
const faceFor = (inviteeRole: OrgInviteRole): PortalType => inviteeRole;

/**
 * The notification an invitee receives. It is a *notification*, not an action: there is no
 * token, so the URL is just the app's front door and nothing in this mail grants anything —
 * the invitee signs in and finds the invite in their inbox, keyed by this address. That is
 * also why a forwarded copy is harmless, and why it doesn't matter whether the address
 * already has an account.
 */
const inviteEmail = (
  inviterName: string,
  inviteeRole: OrgInviteRole,
  to: string,
): EmailMessage => ({
  to,
  subject: `${inviterName} invited your company to connect on XOR`,
  text:
    `${inviterName} wants to connect with your company as a ${inviteeRole} on XOR.\n\n` +
    `Sign in at ${env.appUrl} and open Invites to accept.\n\n` +
    `This invite expires in ${env.inviteExpiryDays} days.`,
  html:
    `<p><strong>${inviterName}</strong> wants to connect with your company as a ` +
    `${inviteeRole} on XOR.</p>` +
    `<p>Sign in at <a href="${env.appUrl}">${env.appUrl}</a> and open Invites to accept.</p>` +
    `<p>This invite expires in ${env.inviteExpiryDays} days.</p>`,
});

/** The context every inviter-side call carries: which org is acting, through which face, and
 *  which of its members is doing it. Resolved from the caller's membership, never the body. */
type InviterContext = {
  inviterOrgId: string;
  inviteeRole: OrgInviteRole;
  invitedByMembershipId: string;
};

/** The invitee acting on their own behalf. Identified by email — the handle that works before
 *  they have any membership — with the user id along for resolving their orgs. */
type InviteeContext = { userId: string; email: string };

/** An owner acting for the org a member routed an invite to. `inviteeRole` here is the
 *  caller's OWN face (see `faceFor`), not its inverse. No role field: `requireRole('owner')`
 *  on the route has already proved it, so carrying it would only invite a second check that
 *  could disagree with the first. */
type OwnerContext = {
  orgId: string;
  inviteeRole: OrgInviteRole;
  membershipId: string;
};

const notFound = () => createError(404, 'Invite not found');

/** Why an invite can't be acted on right now. Expiry is 410 (it was valid and lapsed);
 *  a wrong stage is 409 (someone already dealt with it). */
const requireStage = (invite: OrgInviteRow, allowed: OrgInviteRow['status'][]): void => {
  if (!allowed.includes(invite.status)) {
    throw createError(
      409,
      `This invite is ${invite.status} and can no longer be changed`,
      {
        code: 'INVITE_NOT_ACTIONABLE',
      },
    );
  }
  if (invite.expiresAt.getTime() < Date.now()) {
    throw createError(410, 'This invite has expired', { code: 'INVITE_EXPIRED' });
  }
};

/**
 * Partner-invite business logic. An invite says "org A wants to form a customer<->vendor link
 * with the person at email B" — nothing more. We deliberately do NOT resolve B's orgs at send
 * time: the invite is addressed to a person, so they choose which of their orgs to connect,
 * and (unless they own it) that org's owner finalizes.
 *
 * Dependencies injected (the controller binds the repo to the request db), so the service
 * stays pure orchestration.
 */
export const createOrgInvitesService = (deps: { repo: OrgInvitesRepository }) => {
  const { repo } = deps;

  // --- Inviter side ---------------------------------------------------------

  /**
   * Create the invite row and notify the invitee. Always an invite — never a direct link,
   * even when the email already has a matching org. The repo's create enforces the
   * one-pending-per-(inviter, email, role) rule (re-inviting revokes the prior pending one).
   *
   * The email is best-effort: the row is the source of truth (the invitee finds it in their
   * inbox regardless, and it can be resent), so a mail hiccup must not fail the request.
   */
  const createInvite = async (
    ctx: InviterContext,
    input: CreateOrgInviteInput,
  ): Promise<SentOrgInvite> => {
    const invite = await repo.createInvite({
      inviterOrgId: ctx.inviterOrgId,
      inviteeRole: ctx.inviteeRole,
      email: input.email,
      services: input.services,
      invitedByMembershipId: ctx.invitedByMembershipId,
      expiresAt: new Date(Date.now() + env.inviteExpiryDays * DAY_MS),
    });
    logger.info(
      {
        inviteId: invite.id,
        inviterOrgId: ctx.inviterOrgId,
        inviteeRole: ctx.inviteeRole,
      },
      'partner invite created',
    );
    try {
      const inviterName = (await repo.findOrgName(ctx.inviterOrgId)) ?? 'A company';
      await sendEmail(inviteEmail(inviterName, ctx.inviteeRole, input.email));
    } catch (err) {
      logger.warn(
        { err, inviteId: invite.id, inviterOrgId: ctx.inviterOrgId },
        'partner invite email failed',
      );
    }
    return toSentOrgInvite(invite);
  };

  /** A page of the invites this org sent through this face (search / status / paging). */
  const listSentInvites = async (
    ctx: Pick<InviterContext, 'inviterOrgId' | 'inviteeRole'>,
    query: ListSentInvitesQuery,
  ): Promise<SentOrgInviteList> => {
    const { search, status, limit, offset } = query;
    const { rows, total } = await repo.listSentInvites({
      inviterOrgId: ctx.inviterOrgId,
      inviteeRole: ctx.inviteeRole,
      search,
      status,
      limit,
      offset,
    });
    return {
      invites: rows.map(toSentOrgInvite),
      pagination: { total, limit, offset },
    };
  };

  /** Revoke a pending invite this org sent, returning it. 404 if not theirs/absent; 409 if
   *  it's no longer pending (the invitee already acted on it). */
  const revokeInvite = async (
    ctx: Pick<InviterContext, 'inviterOrgId' | 'inviteeRole'>,
    id: string,
  ): Promise<SentOrgInvite> => {
    const outcome = await repo.revokeInvite(ctx.inviterOrgId, ctx.inviteeRole, id);
    if ('ok' in outcome) return toSentOrgInvite(outcome.invite);
    if (outcome.reason === 'not_found') throw notFound();
    throw createError(409, 'Only a pending invite can be revoked', {
      code: 'INVITE_NOT_PENDING',
    });
  };

  // --- Invitee side (portal-neutral) ----------------------------------------

  /**
   * The invitee's inbox. Each invite carries the caller's orgs on the face it needs, so the
   * client can render the picker without a per-portal round trip this neutral route couldn't
   * make anyway. An empty `eligibleOrgs` is the "create or enable an org first" signal.
   */
  const listInbox = async (
    caller: InviteeContext,
    query: ListInviteQueueQuery,
  ): Promise<Inbox> => {
    const { limit, offset } = query;
    const [{ rows, total }, userOrgs] = await Promise.all([
      repo.listInboxForEmail({ email: caller.email, limit, offset }),
      repo.listUserOrgs(caller.userId),
    ]);
    // One clock reading for the whole page, so two rows can't disagree about "now".
    const now = Date.now();
    return {
      invites: rows.map((r) =>
        toInboxInvite(r, {
          expired: r.expiresAt.getTime() < now,
          eligibleOrgs: userOrgs
            .filter((o) => o.portalType === faceFor(r.inviteeRole))
            // An org can't be its own partner; the DB check constraint agrees.
            .filter((o) => o.orgId !== r.inviterOrgId)
            .map(toEligibleOrg),
        }),
      ),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Accept an invite through one of the caller's existing orgs.
   *
   * Two paths, decided by the caller's role in that org — never by the client:
   *  - **owner** -> the link is created `active` and the invite closes as `accepted`,
   *    atomically — both companies have agreed, so there is nobody left to wait for;
   *  - **anyone else** -> the invite becomes `org_selected` and waits for one of that org's
   *    owners to finalize. A member may commit their own preference, not their company.
   *
   * An already-routed (`org_selected`) invite is still acceptable here, because it stays in
   * the invitee's inbox and an owner who opens it should not be told to go and find a
   * different route. It may only be accepted through the org it was routed to, though — and
   * only by an owner, since re-routing would let a member undo another member's choice.
   */
  const acceptInvite = async (
    caller: InviteeContext,
    inviteId: string,
    input: AcceptInviteInput,
  ): Promise<InviteActionResult> => {
    const invite = await repo.findInviteById(inviteId);
    if (!invite) throw notFound();
    // Same 404 as "no such invite": an id alone must not confirm that someone else was
    // invited. Compared case-insensitively for the same reason the member-join flow does it —
    // both sides are normalised on write, and a stray capital must not hide someone's invite.
    if (invite.email.toLowerCase() !== caller.email.toLowerCase()) throw notFound();
    requireStage(invite, ['pending', 'org_selected']);

    if (input.orgId === invite.inviterOrgId) {
      throw createError(400, 'An organization cannot be its own partner', {
        code: 'SELF_LINK',
      });
    }
    if (invite.status === 'org_selected' && invite.selectedOrgId !== input.orgId) {
      throw createError(
        409,
        'This invite has already been routed to a different organization',
        { code: 'INVITE_ALREADY_ROUTED' },
      );
    }

    const membership = await repo.findMembership(
      caller.userId,
      input.orgId,
      faceFor(invite.inviteeRole),
    );

    if (!membership) {
      throw createError(
        403,
        `You have no ${invite.inviteeRole}-side membership in that organization`,
        { code: 'NOT_ON_REQUIRED_FACE' },
      );
    }

    if (membership.role !== 'owner') {
      if (invite.status === 'org_selected') {
        throw createError(
          409,
          'This invite is already with the owners of that organization',
          { code: 'INVITE_AWAITING_OWNER' },
        );
      }
      const selected = await repo.selectOrgForInvite(inviteId, input.orgId);
      // Lost a race with another member (or the inviter's revoke) between read and write.
      if (!selected) {
        throw createError(409, 'This invite has already been acted on', {
          code: 'INVITE_NOT_ACTIONABLE',
        });
      }
      logger.info(
        { inviteId, selectedOrgId: input.orgId, membershipId: membership.id },
        'partner invite routed to org owners',
      );
      return toInviteActionResult(selected, null);
    }

    return finalize(invite, {
      selectedOrgId: input.orgId,
      acceptedByMembershipId: membership.id,
    });
  };

  /** Decline an invite addressed to the caller. Only a `pending` one: once a member has routed
   *  it to an org, declining is that org's owner's call (`/incoming-invites/:id/decline`). */
  const rejectInvite = async (
    caller: InviteeContext,
    inviteId: string,
  ): Promise<InviteActionResult> => {
    const invite = await repo.findInviteById(inviteId);
    if (!invite) throw notFound();
    if (invite.email.toLowerCase() !== caller.email.toLowerCase()) throw notFound();
    requireStage(invite, ['pending']);

    const rejected = await repo.rejectInvite(inviteId, ['pending']);
    if (!rejected) {
      throw createError(409, 'This invite has already been acted on', {
        code: 'INVITE_NOT_ACTIONABLE',
      });
    }
    logger.info({ inviteId }, 'partner invite rejected by invitee');
    return toInviteActionResult(rejected, null);
  };

  // --- Owner side (org-scoped, on the face the org was invited as) -----------

  /** Invites a member routed to this org, waiting on an owner. Any member may look; only an
   *  owner may act. */
  const listIncoming = async (
    ctx: Pick<OwnerContext, 'orgId' | 'inviteeRole'>,
    query: ListInviteQueueQuery,
  ): Promise<IncomingInviteList> => {
    const { limit, offset } = query;
    const { rows, total } = await repo.listIncoming({
      selectedOrgId: ctx.orgId,
      inviteeRole: ctx.inviteeRole,
      limit,
      offset,
    });
    const now = Date.now();
    return {
      invites: rows.map((r) =>
        toIncomingInvite(r, { expired: r.expiresAt.getTime() < now }),
      ),
      pagination: { total, limit, offset },
    };
  };

  /**
   * The invite must already be routed to this org, on this face — otherwise it isn't in this
   * queue and we answer 404 rather than confirming an invite the caller can't see.
   */
  const loadIncoming = async (
    ctx: Pick<OwnerContext, 'orgId' | 'inviteeRole'>,
    inviteId: string,
  ): Promise<OrgInviteRow> => {
    const invite = await repo.findInviteById(inviteId);
    if (!invite) throw notFound();
    if (invite.selectedOrgId !== ctx.orgId) throw notFound();
    if (invite.inviteeRole !== ctx.inviteeRole) throw notFound();
    requireStage(invite, ['org_selected']);
    return invite;
  };

  /** An owner approves what a member routed: creates the link and closes the invite. */
  const finalizeIncoming = async (
    ctx: OwnerContext,
    inviteId: string,
  ): Promise<InviteActionResult> => {
    const invite = await loadIncoming(ctx, inviteId);
    return finalize(invite, {
      selectedOrgId: ctx.orgId,
      acceptedByMembershipId: ctx.membershipId,
    });
  };

  /** An owner declines what a member routed. The invite ends; the inviter sees `rejected`. */
  const declineIncoming = async (
    ctx: OwnerContext,
    inviteId: string,
  ): Promise<InviteActionResult> => {
    await loadIncoming(ctx, inviteId);
    const rejected = await repo.rejectInvite(inviteId, ['org_selected']);
    if (!rejected) {
      throw createError(409, 'This invite has already been acted on', {
        code: 'INVITE_NOT_ACTIONABLE',
      });
    }
    logger.info(
      { inviteId, orgId: ctx.orgId, membershipId: ctx.membershipId },
      'partner invite declined by owner',
    );
    return toInviteActionResult(rejected, null);
  };

  /**
   * The one place an invite turns into a relationship — shared by the owner-direct accept and
   * the owner's finalize, so both produce exactly the same writes.
   */
  const finalize = async (
    invite: OrgInviteRow,
    by: { selectedOrgId: string; acceptedByMembershipId: string },
  ): Promise<InviteActionResult> => {
    const outcome = await repo.acceptInvite({
      inviteId: invite.id,
      selectedOrgId: by.selectedOrgId,
      acceptedByMembershipId: by.acceptedByMembershipId,
      inviterOrgId: invite.inviterOrgId,
      inviteeRole: invite.inviteeRole,
      services: invite.services,
    });
    if ('reason' in outcome) {
      throw createError(409, 'These organizations are already connected', {
        code: 'ALREADY_LINKED',
      });
    }
    logger.info(
      {
        inviteId: invite.id,
        relationshipId: outcome.relationshipId,
        selectedOrgId: by.selectedOrgId,
        inviteeRole: invite.inviteeRole,
      },
      'partner invite accepted; relationship active',
    );
    return toInviteActionResult(outcome.invite, outcome.relationshipId);
  };

  return {
    createInvite,
    listSentInvites,
    revokeInvite,
    listInbox,
    acceptInvite,
    rejectInvite,
    listIncoming,
    finalizeIncoming,
    declineIncoming,
  };
};

export type OrgInvitesService = ReturnType<typeof createOrgInvitesService>;
