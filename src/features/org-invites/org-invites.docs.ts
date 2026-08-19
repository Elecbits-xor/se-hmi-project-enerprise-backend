import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  acceptInviteSchema,
  createOrgInviteSchema,
  inboxSchema,
  incomingInviteListSchema,
  inviteActionResultSchema,
  listInviteQueueQuerySchema,
  listSentInvitesQuerySchema,
  sentOrgInviteListSchema,
  sentOrgInviteSchema,
} from './org-invites.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const orgIdParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const idParam = z.object({ id: z.string().uuid() });

/**
 * The two faces the org-scoped invite routes are mounted on. Each tree has its own route file
 * (org-invites.routes.ts / org-invites.vendor.routes.ts) but they register the same shapes
 * against the same controller, so the paths are generated from this table rather than written
 * out twice — the docs then can't drift from one tree to the other.
 *
 * `invitee` is who this tree INVITES (the inverse of its own face: a customer invites a
 * vendor). `ownFace` is what this tree's org is invited AS on the incoming queue. Both end up
 * under the same tag, because either way the tree gains a partner of that kind.
 */
const FACES = [
  {
    portal: 'customer',
    resource: 'vendor-invites',
    invitee: 'vendor',
    ownFace: 'customer',
    tag: 'Vendors',
  },
  {
    portal: 'vendor',
    resource: 'customer-invites',
    invitee: 'customer',
    ownFace: 'vendor',
    tag: 'Customers',
  },
] as const;

/** OpenAPI registration for partner invites: the sender's routes and the owner's incoming
 *  queue on both portal trees, plus the invitee's portal-neutral inbox. */
export const registerOrgInvitesDocs = (registry: OpenAPIRegistry): void => {
  for (const face of FACES) {
    const sent = `/${face.portal}/orgs/{orgId}/${face.resource}`;
    const incoming = `/${face.portal}/orgs/{orgId}/incoming-invites`;

    registry.registerPath({
      method: 'post',
      path: sent,
      tags: [face.tag],
      summary: `Invite a ${face.invitee} by email — owner`,
      description:
        `Always creates an invite; no relationship is formed here. The ${face.invitee} is ` +
        'identified by email only — their orgs are never resolved, so it makes no difference ' +
        'whether the address already has an account. `services` is the requested-services ask ' +
        'carried on the invite. The invitee is notified by email, but that mail contains no ' +
        'token or link: they sign in and accept from their inbox (`GET /invites`). ' +
        'Re-inviting the same email revokes any invite already outstanding to it — including ' +
        'one a member had routed to their org — so the newest ask is the only live one. ' +
        'A previously ACCEPTED invite is not a blocker: the same person may be connecting ' +
        'a second org they own, and "already connected" is checked at accept, where the ' +
        'org is finally known. Direction ' +
        `(invitee_role = '${face.invitee}') is fixed by the ${face.portal} tree, never sent ` +
        'in the body.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, body: jsonBody(createOrgInviteSchema) },
      responses: {
        201: jsonResponse('The created invite', sentOrgInviteSchema),
        400: errorResponse('Validation error'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not an owner of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: sent,
      tags: [face.tag],
      summary: `List ${face.invitee} invites this org has sent (search, status, paged)`,
      description:
        'Invites sent but not yet accepted. An invited org does NOT appear in the ' +
        `${face.invitee} list until it accepts, since no relationship exists before then. ` +
        'Filter by `status` (pending/org_selected/accepted/rejected/revoked) or `search` ' +
        "(email). Scoped to this face: the other tree's invites are never returned.",
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: listSentInvitesQuerySchema },
      responses: {
        200: jsonResponse('A page of sent invites', sentOrgInviteListSchema),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${sent}/{id}/revoke`,
      tags: [face.tag],
      summary: `Revoke a pending ${face.invitee} invite — owner`,
      description:
        'Sets the invite to `revoked`. Only a still-pending invite can be revoked — once the ' +
        'invitee has acted on it the outcome stands.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The revoked invite', sentOrgInviteSchema),
        400: errorResponse('Invalid invite id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not an owner of this organization'),
        404: errorResponse('Invite not found'),
        409: errorResponse('Invite is not pending (already acted on or revoked)'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: incoming,
      tags: [face.tag],
      summary: 'List invites a member routed to this org, awaiting an owner (paged)',
      description:
        `Invites where a ${face.ownFace}-side member of this org chose it as the org to ` +
        'connect through (status `org_selected`), leaving the company-level decision to an ' +
        'owner. An owner accepting from their own inbox never lands here — that path forms ' +
        'the link in one step. Any member may read; only an owner may finalize or decline.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: listInviteQueueQuerySchema },
      responses: {
        200: jsonResponse(
          'A page of invites awaiting this org',
          incomingInviteListSchema,
        ),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${incoming}/{id}/finalize`,
      tags: [face.tag],
      summary: 'Approve a routed invite — owner (creates the link)',
      description:
        'Closes the invite as `accepted` and creates the `org_relationships` row as `active`, ' +
        'in one transaction. Both companies have now agreed — the inviter by sending, this ' +
        'owner by finalizing — so the link is live immediately; there is no platform ' +
        'approval step. A previously removed link between the same two orgs is reopened ' +
        'rather than duplicated.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The accepted invite and its link', inviteActionResultSchema),
        400: errorResponse('Invalid invite id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not an owner of this organization'),
        404: errorResponse('No such invite awaiting this organization'),
        409: errorResponse('Already acted on, or the two orgs are already connected'),
        410: errorResponse('Invite has expired'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${incoming}/{id}/decline`,
      tags: [face.tag],
      summary: 'Refuse a routed invite — owner (ends it as rejected)',
      description:
        'The invite ends; no relationship is created and the inviter sees `rejected`. Only an ' +
        'invite still awaiting this org can be declined.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The rejected invite', inviteActionResultSchema),
        400: errorResponse('Invalid invite id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not an owner of this organization'),
        404: errorResponse('No such invite awaiting this organization'),
        409: errorResponse('Invite has already been acted on'),
        410: errorResponse('Invite has expired'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  // --- The invitee's own side: portal-neutral --------------------------------

  registry.registerPath({
    method: 'get',
    path: '/invites',
    tags: ['Invites'],
    summary: 'The invite inbox for the signed-in user (paged)',
    description:
      'Every partner invite awaiting the caller, matched on their account email — so an ' +
      'invite is visible only to the address it was sent to. Portal-neutral: an invite is ' +
      'addressed to a person, who may connect through any of their faces. Each entry carries ' +
      '`eligibleOrgs`, the orgs the caller holds on the face that invite needs, each flagged ' +
      'with `canFinalize` (owners form the link outright; anyone else routes it to their ' +
      'owners). An empty `eligibleOrgs` means create an org (`POST /{portal}/orgs`) or enable ' +
      'that face first. Expired invites are still listed, flagged `expired`.',
    security: [{ bearerAuth: [] }],
    request: { query: listInviteQueueQuerySchema },
    responses: {
      200: jsonResponse('A page of invites awaiting the caller', inboxSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/invites/{id}/accept',
    tags: ['Invites'],
    summary: 'Accept an invite through one of your organizations',
    description:
      'Pass an `orgId` the caller already belongs to on the face the invite needs (see ' +
      '`eligibleOrgs`). If they OWN that org the link is created `active` immediately and ' +
      'the invite closes as `accepted`; otherwise the invite becomes `org_selected` and waits ' +
      "for one of that org's owners to finalize — a member may commit their own preference, " +
      'not their company. Read the returned `status` for which happened. Creating an org is a ' +
      'separate call first; this route only picks an existing one.\n\n' +
      'An invite a member already routed stays in the inbox, so an OWNER may accept it here ' +
      'too — but only through the org it was routed to (`selectedOrgId`), and only an owner: ' +
      'another member gets 409, since re-routing would undo the first choice.',
    security: [{ bearerAuth: [] }],
    request: { params: idParam, body: jsonBody(acceptInviteSchema) },
    responses: {
      200: jsonResponse('What the accept did', inviteActionResultSchema),
      400: errorResponse('Invalid invite id, validation error, or self-link'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No membership on the face this invite needs'),
      404: errorResponse('Invite not found, or not addressed to this account'),
      409: errorResponse(
        'Already acted on; routed to a different org; awaiting an owner; or the two orgs ' +
          'are already connected',
      ),
      410: errorResponse('Invite has expired'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/invites/{id}/reject',
    tags: ['Invites'],
    summary: 'Decline an invite addressed to you',
    description:
      'Ends the invite as `rejected`. Only a still-pending one: once a member has routed it ' +
      "to an org, declining becomes that org's owner's call via " +
      '`POST /{portal}/orgs/{orgId}/incoming-invites/{id}/decline`.',
    security: [{ bearerAuth: [] }],
    request: { params: idParam },
    responses: {
      200: jsonResponse('The rejected invite', inviteActionResultSchema),
      400: errorResponse('Invalid invite id'),
      401: errorResponse('Missing, invalid, or expired token'),
      404: errorResponse('Invite not found, or not addressed to this account'),
      409: errorResponse('Invite has already been acted on'),
      410: errorResponse('Invite has expired'),
      default: errorResponse('Unexpected error'),
    },
  });
};
