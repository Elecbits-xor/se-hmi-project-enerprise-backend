import { createHash, randomBytes } from 'node:crypto';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import type { PortalType } from '../../shared/constants/constants.js';
import { cognitoConfirmSignUp, cognitoSignUp } from '../../shared/cognito.js';
import { sendEmail } from '../../shared/email.js';
import { toInvitation } from './invitations.dto.js';
import type { InvitationRow, InvitationsRepository } from './invitations.repository.js';
import type {
  CreateInvitationInput,
  InvitationConfirmInput,
  InvitationSignupInput,
} from './invitations.schema.js';
import type {
  Invitation,
  InvitationAcceptResult,
  InvitationPreview,
  InvitationSignupResult,
} from './invitations.types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** sha256 of the raw token — only the hash is ever stored. */
const hashToken = (raw: string): string => createHash('sha256').update(raw).digest('hex');

/**
 * Invitations business logic. Owners create/list/revoke invitations for their
 * org; invitees accept via a tokenized link (existing users log in and accept;
 * new users sign up + confirm, which also joins them). Factory function + DI.
 */
export const createInvitationsService = (deps: { repo: InvitationsRepository }) => {
  const { repo } = deps;

  // A token is only actionable while pending and unexpired.
  const requireUsable = (inv: InvitationRow | undefined): InvitationRow => {
    if (!inv) throw createError(404, 'Invitation not found');
    if (inv.status === 'accepted') throw createError(410, 'Invitation already accepted');
    if (inv.status === 'revoked') throw createError(410, 'Invitation has been revoked');
    if (inv.expiresAt.getTime() < Date.now()) {
      throw createError(410, 'Invitation has expired');
    }
    return inv;
  };

  const sendInvitationEmail = async (
    email: string,
    orgName: string,
    role: string,
    link: string,
  ): Promise<void> => {
    const subject = `You're invited to join ${orgName}`;
    const text =
      `You've been invited to join ${orgName} as ${role}.\n\n` +
      `Accept your invitation: ${link}\n\n` +
      `This link expires in ${env.inviteExpiryDays} days.`;
    const html =
      `<p>You've been invited to join <strong>${orgName}</strong> as <strong>${role}</strong>.</p>` +
      `<p><a href="${link}">Accept your invitation</a></p>` +
      `<p>This link expires in ${env.inviteExpiryDays} days.</p>`;
    await sendEmail({ to: email, subject, html, text });
  };

  /** Owner creates an invitation and emails the link. */
  const create = async (
    input: CreateInvitationInput,
    ctx: { orgId: string; invitedByMembershipId: string },
  ): Promise<Invitation> => {
    if (await repo.isMember(ctx.orgId, input.email)) {
      throw createError(409, 'This person is already a member of the organization', {
        code: 'ALREADY_MEMBER',
      });
    }
    // Re-inviting replaces any outstanding pending invite (partial-unique index).
    await repo.revokePending(ctx.orgId, input.email);

    const rawToken = randomBytes(32).toString('base64url');
    const invitation = await repo.insert({
      orgId: ctx.orgId,
      email: input.email,
      role: input.role,
      tokenHash: hashToken(rawToken),
      invitedByMembershipId: ctx.invitedByMembershipId,
      expiresAt: new Date(Date.now() + env.inviteExpiryDays * DAY_MS),
    });

    const org = await repo.findOrgById(ctx.orgId);
    const link = `${env.appUrl}/invite?token=${rawToken}`;
    await sendInvitationEmail(
      input.email,
      org?.name ?? 'an organization',
      input.role,
      link,
    );

    return toInvitation(invitation);
  };

  const list = async (orgId: string): Promise<Invitation[]> =>
    (await repo.listByOrg(orgId)).map(toInvitation);

  const revoke = async (orgId: string, id: string): Promise<Invitation> => {
    const revoked = await repo.revokeById(orgId, id);
    if (!revoked) throw createError(404, 'Pending invitation not found');
    return toInvitation(revoked);
  };

  /** Public preview so the client can show details and choose login vs signup. */
  const preview = async (token: string): Promise<InvitationPreview> => {
    const inv = await repo.findByTokenHash(hashToken(token));
    if (!inv) throw createError(404, 'Invitation not found');
    const org = await repo.findOrgById(inv.orgId);
    const expired = inv.expiresAt.getTime() < Date.now();
    return {
      orgId: inv.orgId,
      orgName: org?.name ?? '',
      email: inv.email,
      role: inv.role,
      status: inv.status,
      expiresAt: inv.expiresAt.toISOString(),
      expired,
      usable: inv.status === 'pending' && !expired,
      userExists: Boolean(await repo.findUserByEmail(inv.email)),
    };
  };

  /**
   * Existing, authenticated user accepts. Their email must match the invite.
   * `portalType` is the tree it arrived on — the invitation records none, so this
   * decides which face they join.
   */
  const acceptExisting = async (
    token: string,
    authUser: { userId: string; email: string },
    portalType: PortalType,
  ): Promise<InvitationAcceptResult> => {
    const inv = requireUsable(await repo.findByTokenHash(hashToken(token)));
    if (authUser.email.toLowerCase() !== inv.email.toLowerCase()) {
      throw createError(403, 'This invitation was sent to a different email address');
    }
    await repo.acceptExisting({ invitation: inv, userId: authUser.userId, portalType });
    return { orgId: inv.orgId, role: inv.role, joined: true };
  };

  /** New user: create the Cognito account (no org) and trigger the email code. */
  const signup = async (
    token: string,
    input: InvitationSignupInput,
  ): Promise<InvitationSignupResult> => {
    const inv = requireUsable(await repo.findByTokenHash(hashToken(token)));
    if (await repo.findUserByEmail(inv.email)) {
      throw createError(
        409,
        'An account with this email already exists — log in and accept the invitation',
        { code: 'ACCOUNT_EXISTS' },
      );
    }
    const cognitoSub = await cognitoSignUp({
      email: inv.email,
      password: input.password,
      fullName: input.fullName,
    });
    await repo.linkUnconfirmedUser({
      email: inv.email,
      cognitoSub,
      fullName: input.fullName,
    });
    return { email: inv.email, codeSent: true };
  };

  /** New user: confirm the code, verify the email, and join the org. */
  const confirm = async (
    token: string,
    input: InvitationConfirmInput,
    portalType: PortalType,
  ): Promise<InvitationAcceptResult> => {
    const inv = requireUsable(await repo.findByTokenHash(hashToken(token)));
    await cognitoConfirmSignUp(inv.email, input.code);
    const user = await repo.findUserByEmail(inv.email);
    if (!user) throw createError(400, 'Complete signup before confirming');
    await repo.confirmNewUser({ invitation: inv, userId: user.id, portalType });
    return { orgId: inv.orgId, role: inv.role, joined: true };
  };

  return { create, list, revoke, preview, acceptExisting, signup, confirm };
};

export type InvitationsService = ReturnType<typeof createInvitationsService>;
