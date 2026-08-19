import type { OrgInviteRow } from '../../db/schema/index.js';
import type { InviteAudienceRow, UserOrgRow } from './org-invites.repository.js';
import type {
  EligibleOrg,
  InboxInvite,
  IncomingInvite,
  InviteActionResult,
  SentOrgInvite,
} from './org-invites.schema.js';

/**
 * Pure row -> response mappers for partner invites. Each return type is the `z.infer<>` DTO,
 * so a schema change fails to compile here until the mapper is updated — the response can't
 * silently drift from what's documented.
 *
 * `expired` is time-dependent, so the service computes it and passes it in; that keeps these
 * deterministic and leaves one clock reading per request instead of one per row.
 */
export const toSentOrgInvite = (i: OrgInviteRow): SentOrgInvite => ({
  id: i.id,
  email: i.email,
  inviteeRole: i.inviteeRole,
  services: i.services,
  status: i.status,
  createdAt: i.createdAt.toISOString(),
  expiresAt: i.expiresAt.toISOString(),
  acceptedAt: i.acceptedAt ? i.acceptedAt.toISOString() : null,
});

/** One of the caller's orgs, as an option for accepting an invite. Only an owner's accept
 *  forms the link outright, so the role is surfaced as `canFinalize` too. */
export const toEligibleOrg = (o: UserOrgRow): EligibleOrg => ({
  orgId: o.orgId,
  name: o.name,
  slug: o.slug,
  role: o.role,
  canFinalize: o.role === 'owner',
});

/** An invite in the invitee's inbox, with the orgs they could accept it through. */
export const toInboxInvite = (
  r: InviteAudienceRow,
  ctx: { expired: boolean; eligibleOrgs: EligibleOrg[] },
): InboxInvite => ({
  id: r.id,
  inviterOrg: { id: r.inviterOrgId, name: r.inviterOrgName, slug: r.inviterOrgSlug },
  invitedByName: r.invitedByName,
  inviteeRole: r.inviteeRole,
  services: r.services,
  status: r.status,
  selectedOrgId: r.selectedOrgId,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
  expired: ctx.expired,
  eligibleOrgs: ctx.eligibleOrgs,
});

/** An invite awaiting an owner's finalize — the inbox shape minus the org picker, since a
 *  member has already chosen. */
export const toIncomingInvite = (
  r: InviteAudienceRow,
  ctx: { expired: boolean },
): IncomingInvite => ({
  id: r.id,
  inviterOrg: { id: r.inviterOrgId, name: r.inviterOrgName, slug: r.inviterOrgSlug },
  invitedByName: r.invitedByName,
  inviteeRole: r.inviteeRole,
  services: r.services,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
  expired: ctx.expired,
});

/** The result of acting on an invite. `relationshipId` is set only when the action formed a
 *  link (status 'accepted'), which is why the two travel together. */
export const toInviteActionResult = (
  i: OrgInviteRow,
  relationshipId: string | null,
): InviteActionResult => ({
  inviteId: i.id,
  status: i.status,
  selectedOrgId: i.selectedOrgId,
  relationshipId,
});
