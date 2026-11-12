import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { orgMemberSchema, updateMemberRoleSchema } from './members.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });
const memberParam = orgIdParam.extend({ membershipId: z.string().uuid() });

// The portals that carry an org roster. The same router is mounted on each tree and
// scopes to that face's members (via req.membership.portalType), so the docs are
// generated per portal — like auth/me. Platform is absent: it has no org-scoped roster.
const ROSTER_PORTALS = ['customer', 'vendor'] as const;

/** OpenAPI registration for the members (roster) routes, per portal that mounts them. */
export const registerMembersDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of ROSTER_PORTALS) {
    const tags = [`Members (${portal})`];
    const base = `/${portal}/orgs/{orgId}/members`;

    registry.registerPath({
      method: 'get',
      path: base,
      tags,
      summary: "List the org's members",
      description:
        "Every member of the org on the caller's portal. Open to any member, so a teammate can " +
        'be picked anywhere one is needed; changing the roster stays owner-only.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The org roster', z.array(orgMemberSchema)),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of the org'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${base}/{membershipId}`,
      tags,
      summary: "Change a member's role (owner only)",
      description:
        'Sets the role to `admin`, `member` or any custom label (`Buyer`). Built-in names are ' +
        'stored lower-case. The role is a label only — it grants no access. `owner` is refused; ' +
        'use the transfer endpoint.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam, body: jsonBody(updateMemberRoleSchema) },
      responses: {
        200: jsonResponse('The updated member', orgMemberSchema),
        400: errorResponse('Invalid id or request body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        409: errorResponse('The member is the owner; transfer ownership first'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/{membershipId}/owner`,
      tags,
      summary: 'Transfer ownership to a member (owner only)',
      description:
        'The only way to grant the owner role — PATCH refuses it by name. There is one owner per ' +
        'org face, so the current owner becomes `admin` with Standard Access. Clears the stored ' +
        'groups and permissions of the new owner, since an owner is not permission-resolved. ' +
        'Idempotent.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam },
      responses: {
        200: jsonResponse('The member, now an owner', orgMemberSchema),
        400: errorResponse('Invalid id'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        500: errorResponse('The Standard Access group is missing (seeding failure)'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'delete',
      path: `${base}/{membershipId}`,
      tags,
      summary: 'Remove a member (owner only)',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam },
      responses: {
        204: { description: 'Removed' },
        400: errorResponse('Invalid id'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        409: errorResponse('The member is the owner; transfer ownership first'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
