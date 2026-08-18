import { createHash, randomBytes } from 'node:crypto';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { cognitoSignUp } from '../../shared/cognito.js';
import { sendEmail, type EmailMessage } from '../../shared/email.js';
import { slugify } from '../../shared/helpers/helpers.js';
import type { SignupInput } from '../auth/auth.schema.js';
import type { OrgInviteRow } from '../../db/schema/index.js';
import {
  toLinkedVendor,
  toOrgInvitePreview,
  toOrgInviteSummary,
  toSentVendorInvite,
  toVendorRelationship,
} from './relationships.dto.js';
import type { RelationshipsRepository } from './relationships.repository.js';
import type {
  AddVendorInput,
  AddVendorResult,
  CreateVendorInviteInput,
  ListSentInvitesQuery,
  ListVendorsQuery,
  OnboardingSignupResult,
  OrgInvitePreview,
  SentVendorInvite,
  SentVendorInviteList,
  VendorList,
  VendorRelationship,
} from './relationships.schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A vendor already linked to this customer (live link, or a concurrent add won the race). */
const alreadyAdded = () =>
  createError(409, 'This vendor is already added', { code: 'VENDOR_ALREADY_ADDED' });

/** sha256 of the raw token — only the hash is ever stored (mirrors the invitations flow). */
const hashToken = (raw: string): string => createHash('sha256').update(raw).digest('hex');

/** An org_invite is actionable only while pending and unexpired (mirrors the invitations flow). */
const requireUsableInvite = (invite: OrgInviteRow | undefined): OrgInviteRow => {
  if (!invite) throw createError(404, 'Invite not found');
  if (invite.status === 'accepted') throw createError(410, 'Invite already accepted');
  if (invite.status === 'revoked') throw createError(410, 'Invite has been revoked');
  if (invite.expiresAt.getTime() < Date.now())
    throw createError(410, 'Invite has expired');
  return invite;
};

/** The onboarding email an off-platform vendor receives. */
const vendorInviteEmail = (
  inviterName: string,
  to: string,
  link: string,
): EmailMessage => ({
  to,
  subject: `${inviterName} invited your company to join as a vendor`,
  text:
    `${inviterName} wants to add your company as a vendor on XOR.\n\n` +
    `Get started: ${link}\n\n` +
    `This link expires in ${env.inviteExpiryDays} days.`,
  html:
    `<p><strong>${inviterName}</strong> wants to add your company as a vendor on XOR.</p>` +
    `<p><a href="${link}">Get started</a></p>` +
    `<p>This link expires in ${env.inviteExpiryDays} days.</p>`,
});

/**
 * Customer<->vendor relationship business logic. The customer's view of its vendors (paged)
 * and adding a vendor (link an existing vendor org, or invite an off-platform one). Scoped
 * by the caller's org (the customer side of the link). Dependencies injected (the controller
 * binds the repo to the request db), so the service stays pure orchestration.
 */
export const createRelationshipsService = (deps: { repo: RelationshipsRepository }) => {
  const { repo } = deps;

  /** A page of the customer's vendors (search / status / paging), newest-added first. */
  const listVendors = async (
    customerOrgId: string,
    query: ListVendorsQuery,
  ): Promise<VendorList> => {
    const { search, status, limit, offset } = query;
    const { rows, total } = await repo.listVendors({
      customerOrgId,
      search,
      status,
      limit,
      offset,
    });
    return {
      vendors: rows.map(toVendorRelationship),
      pagination: { total, limit, offset },
    };
  };

  /** Create + send the onboarding invite for a vendor. Email is best-effort: the invite row is
   *  the source of truth (it can be resent), so a mail hiccup doesn't fail the request. Takes
   *  only email + services so both the old add-vendor path and the new create-invite path share it. */
  const inviteOffPlatformVendor = async (
    ctx: { customerOrgId: string; invitedByMembershipId: string },
    input: { email: string; services: string[] },
  ) => {
    const rawToken = randomBytes(32).toString('base64url');
    const invite = await repo.createVendorInvite({
      inviterOrgId: ctx.customerOrgId,
      email: input.email,
      services: input.services,
      tokenHash: hashToken(rawToken),
      invitedByMembershipId: ctx.invitedByMembershipId,
      expiresAt: new Date(Date.now() + env.inviteExpiryDays * DAY_MS),
    });
    try {
      const inviterName = (await repo.findOrgName(ctx.customerOrgId)) ?? 'A company';
      const link = `${env.appUrl}/vendor-invite?token=${rawToken}`;
      await sendEmail(vendorInviteEmail(inviterName, input.email, link));
    } catch (err) {
      logger.warn({ err, inviterOrgId: ctx.customerOrgId }, 'vendor invite email failed');
    }
    return invite;
  };

  /**
   * Add a vendor, identified by email. Three outcomes (see AddVendorResult):
   *  - not on the platform (no vendor account for the email) -> send an onboarding invite;
   *  - exactly one vendor org (or a chosen one) -> create/reopen a pending link;
   *  - several vendor orgs and none chosen -> 409 with candidates to disambiguate.
   *
   * `services` is the customer's requested-services ask, stored on the link (or invite).
   */
  const addVendor = async (
    ctx: { customerOrgId: string; invitedByMembershipId: string },
    input: AddVendorInput,
  ): Promise<AddVendorResult> => {
    // Candidates never include the caller's own org (the resolver excludes it), so a
    // self-add can't resolve to a target — it just yields no/other candidates.
    const candidates = await repo.findVendorOrgsByEmail(input.email, ctx.customerOrgId);

    // No vendor account for this email -> onboarding invite. Any `vendorOrgId` is moot here
    // (it only disambiguates real candidates), so ignore it rather than reject.
    if (candidates.length === 0) {
      const invite = await inviteOffPlatformVendor(ctx, input);
      return { outcome: 'invited', invite: toOrgInviteSummary(invite) };
    }

    // Resolve which vendor org to link.
    let target;
    if (input.vendorOrgId) {
      target = candidates.find((c) => c.orgId === input.vendorOrgId);
      if (!target) {
        throw createError(400, 'vendorOrgId is not a vendor org for this email', {
          code: 'INVALID_VENDOR_ORG',
        });
      }
    } else if (candidates.length === 1) {
      target = candidates[0];
    } else {
      // Ambiguous: the client picks one and resends with vendorOrgId.
      return { outcome: 'ambiguous', candidates };
    }

    const existing = await repo.findRelationship(ctx.customerOrgId, target.orgId);
    let rel;
    if (existing) {
      // A live link (added, request pending, or approved) can't be re-added.
      if (
        existing.status === 'pending' ||
        existing.status === 'pending_approval' ||
        existing.status === 'active'
      ) {
        throw alreadyAdded();
      }
      // 'removed' or 'rejected' -> re-open the same row. The update is status-guarded, so a
      // concurrent re-add returns no row -> the race lost, treat as already added.
      rel = await repo.reactivatePendingRelationship(existing.id, input.services);
      if (!rel) throw alreadyAdded();
    } else {
      try {
        rel = await repo.insertPendingRelationship(
          ctx.customerOrgId,
          target.orgId,
          input.services,
        );
      } catch (err) {
        // Concurrent add created the (customer, vendor) pair first (unique index) -> already added.
        if ((err as { code?: string }).code === '23505') throw alreadyAdded();
        throw err;
      }
    }
    return { outcome: 'linked', relationship: toLinkedVendor(target, rel) };
  };

  /**
   * Create a vendor invite (Plan B). Always an invite: we do NOT resolve the invitee's orgs or
   * form a link here — the invitee picks their org when accepting. The repo's create handles the
   * one-pending-per-(inviter, email, vendor) rule (re-inviting revokes the prior pending one).
   */
  const createVendorInvite = async (
    ctx: { customerOrgId: string; invitedByMembershipId: string },
    input: CreateVendorInviteInput,
  ): Promise<SentVendorInvite> => {
    const invite = await inviteOffPlatformVendor(ctx, input);
    return toSentVendorInvite(invite);
  };

  /** A page of the customer's sent vendor invites (search / status / paging), newest first. */
  const listSentInvites = async (
    inviterOrgId: string,
    query: ListSentInvitesQuery,
  ): Promise<SentVendorInviteList> => {
    const { search, status, limit, offset } = query;
    const { rows, total } = await repo.listSentInvites({
      inviterOrgId,
      search,
      status,
      limit,
      offset,
    });
    return {
      invites: rows.map(toSentVendorInvite),
      pagination: { total, limit, offset },
    };
  };

  /** Revoke a pending vendor invite the customer owns, returning the revoked invite. 404 if
   *  not theirs/absent; 409 if it's no longer pending (already accepted or revoked). */
  const revokeInvite = async (
    inviterOrgId: string,
    id: string,
  ): Promise<SentVendorInvite> => {
    const outcome = await repo.revokeInvite(inviterOrgId, id);
    if ('ok' in outcome) return toSentVendorInvite(outcome.invite);
    if (outcome.reason === 'not_found') throw createError(404, 'Invite not found');
    throw createError(409, 'Only a pending invite can be revoked', {
      code: 'INVITE_NOT_PENDING',
    });
  };

  /** Soft-delete a vendor link (status -> 'removed'), returning the updated vendor. 404 if
   *  not theirs/absent; 409 if it's already removed. */
  const removeVendor = async (
    customerOrgId: string,
    id: string,
  ): Promise<VendorRelationship> => {
    const outcome = await repo.removeVendor(customerOrgId, id);
    if ('ok' in outcome) return toLinkedVendor(outcome.vendor, outcome.rel);
    if (outcome.reason === 'not_found') throw createError(404, 'Vendor not found');
    if (outcome.reason === 'protected') {
      throw createError(403, 'The default vendor cannot be removed', {
        code: 'CANNOT_REMOVE_PLATFORM_VENDOR',
      });
    }
    throw createError(409, 'This vendor is already removed', {
      code: 'VENDOR_ALREADY_REMOVED',
    });
  };

  /**
   * Public preview of an onboarding invite (the invitee's side). No auth — the token is the
   * credential. Reveals the inviter + requested services, and whether the email already has
   * an account (so the client shows signup vs log-in-and-accept). Doesn't require the invite
   * to be usable — the client reads `usable`/`expired`/`status` to decide.
   */
  const previewOnboardingInvite = async (token: string): Promise<OrgInvitePreview> => {
    const invite = await repo.findInviteByTokenHash(hashToken(token));
    if (!invite) throw createError(404, 'Invite not found');
    const [inviterOrgName, userId, inviterName] = await Promise.all([
      repo.findOrgName(invite.inviterOrgId),
      repo.findUserIdByEmail(invite.email),
      invite.invitedByMembershipId
        ? repo.findMemberName(invite.invitedByMembershipId)
        : Promise.resolve(undefined),
    ]);
    return toOrgInvitePreview(invite, {
      inviterOrgName: inviterOrgName ?? '',
      inviterName: inviterName ?? null,
      userExists: Boolean(userId),
      expired: invite.expiresAt.getTime() < Date.now(),
    });
  };

  /**
   * A NEW invited vendor signs up: creates their vendor org + owner membership, consumes the
   * org_invite, and creates the relationship at `pending_approval` — all atomic. The email is
   * fixed by the invite (the body's must match), and onboarding IS the vendor's acceptance, so
   * the link skips `pending`. Verification then goes through the normal `/vendor/auth/confirm`.
   *
   * Validations run BEFORE cognitoSignUp so a rejected onboarding never orphans a Cognito user.
   */
  const onboardingSignup = async (
    token: string,
    input: SignupInput,
  ): Promise<OnboardingSignupResult> => {
    const invite = requireUsableInvite(
      await repo.findInviteByTokenHash(hashToken(token)),
    );
    if (invite.inviteeRole !== 'vendor') {
      throw createError(400, 'This invite is not a vendor onboarding invite');
    }
    if (input.email !== invite.email) {
      throw createError(403, 'This invite was sent to a different email address');
    }
    if (await repo.findUserIdByEmail(invite.email)) {
      throw createError(
        409,
        'An account with this email already exists — log in and accept the invite instead',
        { code: 'ACCOUNT_EXISTS' },
      );
    }
    const orgSlug = slugify(input.orgName);
    if (!orgSlug) {
      throw createError(400, 'Organization name must contain letters or numbers', {
        code: 'INVALID_ORG_NAME',
      });
    }
    if (await repo.findOrgBySlug(orgSlug)) {
      throw createError(409, 'An organization with this name already exists', {
        code: 'ORG_EXISTS',
      });
    }

    const cognitoSub = await cognitoSignUp({
      email: invite.email,
      password: input.password,
      fullName: input.fullName,
    });
    const { orgId, relationshipId } = await repo.onboardVendorFromInvite({
      inviteId: invite.id,
      inviterOrgId: invite.inviterOrgId,
      services: invite.services,
      email: invite.email,
      cognitoSub,
      fullName: input.fullName,
      orgName: input.orgName,
      orgSlug,
    });
    return { email: invite.email, orgId, relationshipId, codeSent: true };
  };

  return {
    listVendors,
    addVendor,
    createVendorInvite,
    listSentInvites,
    revokeInvite,
    removeVendor,
    previewOnboardingInvite,
    onboardingSignup,
  };
};

export type RelationshipsService = ReturnType<typeof createRelationshipsService>;
