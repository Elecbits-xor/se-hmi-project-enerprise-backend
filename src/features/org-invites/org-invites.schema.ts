import { z } from '../../shared/zod.js';
import {
  ORG_INVITE_ROLES,
  ORG_INVITE_STATUSES,
  ROLES,
} from '../../shared/constants/constants.js';

/**
 * Request + response schemas for partner invites (Zod). One set serves both directions:
 * the customer tree's `/vendor-invites` and the vendor tree's `/customer-invites` are the
 * same routes mounted twice, so nothing here names a side — `inviteeRole` carries it, and
 * it is derived from the caller's portal rather than sent by the client.
 */

/**
 * Create a partner invite. The invitee is identified by EMAIL only: we do not resolve which
 * orgs that address belongs to, so it makes no difference whether they're already on the
 * platform. `services` is the requested-services ask carried on the invite until a
 * relationship exists to hold it. Direction is fixed by the mounting tree, never the body.
 */
export const createOrgInviteSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    services: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  })
  .strict()
  .openapi('CreateOrgInvite');

export type CreateOrgInviteInput = z.infer<typeof createOrgInviteSchema>;

/** Query for the org's sent invites: `search` over the invitee email, optional status, paged. */
export const listSentInvitesQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(ORG_INVITE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListSentInvitesQuery = z.infer<typeof listSentInvitesQuerySchema>;

/**
 * Paging for the two invite QUEUES — the invitee's inbox and an org's incoming queue. Neither
 * takes a search or status filter: each answers one fixed question ("what awaits me?" /
 * "what awaits this org?"), so there is nothing to narrow. They are paged rather than capped
 * because nothing forces anyone to act on a queue — a neglected one grows, and a silent
 * `LIMIT` would drop the tail without the client ever knowing.
 */
export const listInviteQueueQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListInviteQueueQuery = z.infer<typeof listInviteQueueQuerySchema>;

/** The paging envelope both queues return — same shape as every other list in the API. */
const paginationShape = z.object({
  total: z.number().int(), // total matching the filter, across all pages
  limit: z.number().int(),
  offset: z.number().int(),
});

/**
 * An invite as its sender sees it. `inviteeRole` is echoed back even though a given route
 * only ever returns one value for it — a client holding both faces reads one shape.
 * `acceptedAt` is null until an owner finalizes.
 */
export const sentOrgInviteSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    inviteeRole: z.enum(ORG_INVITE_ROLES),
    services: z.array(z.string()),
    status: z.enum(ORG_INVITE_STATUSES),
    createdAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    acceptedAt: z.string().datetime().nullable(),
  })
  .openapi('SentOrgInvite');

export type SentOrgInvite = z.infer<typeof sentOrgInviteSchema>;

/** A page of sent invites plus the paging envelope. */
export const sentOrgInviteListSchema = z
  .object({
    invites: z.array(sentOrgInviteSchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('SentOrgInviteList');

export type SentOrgInviteList = z.infer<typeof sentOrgInviteListSchema>;

// --- Invitee side: the neutral inbox, accept, reject -------------------------

/**
 * The parts of an invite both the invitee and the finalising owner see. Neither is the
 * sender, so this leads with WHO is asking rather than who was asked: the inviter org and
 * the person there who sent it (null if their membership is gone). `expired` is computed
 * against `expiresAt` rather than being a status — an expired invite still lists, greyed
 * out, so the client can say "expired" instead of silently dropping it.
 */
const inviteAudienceShape = {
  id: z.string().uuid(),
  inviterOrg: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
  }),
  invitedByName: z.string().nullable(),
  inviteeRole: z.enum(ORG_INVITE_ROLES),
  services: z.array(z.string()),
  status: z.enum(ORG_INVITE_STATUSES),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  expired: z.boolean(),
};

/**
 * One of the caller's orgs that could accept a given invite: a membership on the face the
 * invite needs. `canFinalize` is the role rule made explicit — an owner's accept creates the
 * link outright, anyone else's only routes it to their owners (`org_selected`).
 */
export const eligibleOrgSchema = z
  .object({
    orgId: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    role: z.enum(ROLES),
    canFinalize: z.boolean(),
  })
  .openapi('EligibleOrg');

export type EligibleOrg = z.infer<typeof eligibleOrgSchema>;

/**
 * An invite in the invitee's inbox. `eligibleOrgs` is carried inline on purpose: this route
 * is portal-neutral, so it cannot answer "which orgs do I have on the vendor face?" via
 * `/{portal}/me` — and without it the client can't render the accept picker in one call.
 * Empty means the caller holds no org on that face yet and must create or enable one first.
 */
export const inboxInviteSchema = z
  .object({
    ...inviteAudienceShape,
    // Set once a member has routed this invite to one of their orgs; null while pending.
    selectedOrgId: z.string().uuid().nullable(),
    eligibleOrgs: z.array(eligibleOrgSchema),
  })
  .openapi('InboxInvite');

export type InboxInvite = z.infer<typeof inboxInviteSchema>;

/** A page of the invitee's inbox. */
export const inboxSchema = z
  .object({
    invites: z.array(inboxInviteSchema),
    pagination: paginationShape,
  })
  .openapi('InviteInbox');

export type Inbox = z.infer<typeof inboxSchema>;

/**
 * Accept an invite through one of the caller's EXISTING orgs. Creating an org isn't part of
 * this call — `POST /{portal}/orgs` or `enable-vendor-face`/`enable-customer-face` come
 * first, then the org shows up in `eligibleOrgs` here.
 */
export const acceptInviteSchema = z
  .object({ orgId: z.string().uuid() })
  .strict()
  .openapi('AcceptInvite');

export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

/**
 * What acting on an invite did. No separate `outcome` discriminator: `status` already says
 * it — `accepted` means the link exists and `relationshipId` is set, `org_selected` means it
 * is waiting on an owner of `selectedOrgId`, `rejected` means it's over. Modelling it twice
 * would let the two disagree.
 */
export const inviteActionResultSchema = z
  .object({
    inviteId: z.string().uuid(),
    status: z.enum(ORG_INVITE_STATUSES),
    selectedOrgId: z.string().uuid().nullable(),
    relationshipId: z.string().uuid().nullable(),
  })
  .openapi('InviteActionResult');

export type InviteActionResult = z.infer<typeof inviteActionResultSchema>;

// --- Owner side: invites a member routed to this org ------------------------

/**
 * An invite awaiting this org's owner. Same audience shape as the inbox minus the picker —
 * the org is already chosen, so the only questions left are finalize or decline.
 */
export const incomingInviteSchema = z
  .object(inviteAudienceShape)
  .openapi('IncomingInvite');

export type IncomingInvite = z.infer<typeof incomingInviteSchema>;

/** A page of the org's incoming queue. */
export const incomingInviteListSchema = z
  .object({
    invites: z.array(incomingInviteSchema),
    pagination: paginationShape,
  })
  .openapi('IncomingInviteList');

export type IncomingInviteList = z.infer<typeof incomingInviteListSchema>;
