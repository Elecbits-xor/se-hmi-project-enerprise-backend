import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { ORG_FACES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  accessSelectionSchema,
  assignFromGroupSchema,
  createPermissionGroupSchema,
  effectivePermissionsSchema,
  memberAccessSchema,
  myPermissionsSchema,
  permissionGroupListSchema,
  permissionGroupSchema,
  permissionHierarchySchema,
  roleNamesSchema,
  updatePermissionGroupSchema,
} from './permissions.schema.js';

const orgIdParam = z.object({ orgId: z.string().uuid() });
const memberParam = orgIdParam.extend({ membershipId: z.string().uuid() });
const groupParam = orgIdParam.extend({ groupId: z.string() });

/**
 * OpenAPI registration for the permission routes, generated per org face.
 *
 * `ORG_FACES` rather than a local list: the routers mount on exactly the customer and vendor
 * trees, and the catalogue has no platform rows — so if a third face is ever added, this
 * follows the constant instead of quietly documenting one fewer portal than exists.
 *
 * Each face gets its own paths because the two catalogues genuinely differ: the same key can
 * appear on both and gate different routes, so one merged set of docs would show a customer
 * the vendor's endpoints.
 */
export const registerPermissionsDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of ORG_FACES) {
    const tags = [`Permissions (${portal})`];
    const permissions = `/${portal}/orgs/{orgId}/permissions`;
    const members = `/${portal}/orgs/{orgId}/members`;
    const groups = `/${portal}/orgs/{orgId}/permission-groups`;

    registry.registerPath({
      method: 'get',
      path: `${permissions}/hierarchy`,
      tags,
      summary: 'The permission catalogue for this org and face (any member)',
      description:
        "The system groups for this portal plus the org's own custom groups, as a forest. " +
        'A permission node carries the routes it gates and the permissions it depends on, ' +
        'both informational — the gate is the check in the route, not this list.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The catalogue', permissionHierarchySchema),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${permissions}/me`,
      tags,
      summary: "The caller's own effective permission keys",
      description:
        'An owner returns `isOwner: true` with an EMPTY `permissions` array: owners bypass ' +
        'every check, so there is no set to resolve. Read the flag before the list.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse("The caller's permissions", myPermissionsSchema),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not a member of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${members}/{membershipId}/access`,
      tags,
      summary: "A member's stored access selection (owner only)",
      description:
        'What was ticked — the group ids and inline permission ids — not what it resolves to. ' +
        'Same shape the PUT accepts.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam },
      responses: {
        200: jsonResponse('The stored selection', memberAccessSchema),
        400: errorResponse('Invalid id'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'put',
      path: `${members}/{membershipId}/access`,
      tags,
      summary: "Replace a member's access (owner only)",
      description:
        'A full replace, not a merge. Send the smallest set of fully selected group ids plus ' +
        'any permissions ticked on top; dependencies are implied at resolve time and must not ' +
        "be sent. An empty selection falls back to the portal's Standard Access group. Ids " +
        'that are unknown, on the other face, or owned by another org are a 400 rather than ' +
        'being dropped.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam, body: jsonBody(accessSelectionSchema) },
      responses: {
        200: jsonResponse('The saved selection', memberAccessSchema),
        400: errorResponse('Invalid id, body, group or permission'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        409: errorResponse('The member is an owner and already has full access'),
        500: errorResponse('The default access group is missing (seeding failure)'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${members}/{membershipId}/effective-permissions`,
      tags,
      summary: 'Every permission a member holds, with why (owner only)',
      description:
        'The audit view: each key with its sources — a group the membership holds, an inline ' +
        'tick, or another permission that requires it. One key can have several. An owner ' +
        'returns `isOwner: true` and an empty list, as `/permissions/me` does.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam },
      responses: {
        200: jsonResponse('The effective permissions', effectivePermissionsSchema),
        400: errorResponse('Invalid id'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `/${portal}/orgs/{orgId}/roles`,
      tags,
      summary: 'Role names already in use on this org and face (owner only)',
      description:
        'Suggestions for the invite dialog, so an owner reuses `Procurement Lead` instead of ' +
        'creating a near-duplicate. Includes every role template’s name, held or not. ' +
        'Roles are free-text labels and grant nothing by themselves; the reserved ' +
        '`owner` role is excluded.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The role names in use', roleNamesSchema),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${members}/{membershipId}/access/from-group`,
      tags,
      summary: 'Apply a role template to a member (owner only)',
      description:
        "Replaces the member's access with `{ groupIds: [groupId], permissionIds: [] }` — the " +
        'template by reference, so later edits to it reach this member — and sets their role ' +
        "label to the template's name, in one write. Only this org's custom groups qualify; a " +
        'system group or another org’s group is a 404.',
      security: [{ bearerAuth: [] }],
      request: { params: memberParam, body: jsonBody(assignFromGroupSchema) },
      responses: {
        200: jsonResponse('The saved selection', memberAccessSchema),
        400: errorResponse('Invalid id or body'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Member or role template not found'),
        409: errorResponse('The member is an owner and already has full access'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: groups,
      tags,
      summary: "This org's role templates (owner only)",
      description:
        'Custom permission groups owned by this org on this face, each with the groups and ' +
        'permissions it holds directly. System groups are not listed.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam },
      responses: {
        200: jsonResponse('The role templates', permissionGroupListSchema),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: groups,
      tags,
      summary: 'Create a role template (owner only)',
      description:
        'A named custom group, assigned to nobody. The selection is validated as a member’s ' +
        'is (system groups, this org’s custom groups and this face’s permissions), but ' +
        'an empty one stays empty — Standard Access is a default for members, not templates. ' +
        'The name follows the role-name rules and may not be `owner`.',
      security: [{ bearerAuth: [] }],
      request: { params: orgIdParam, body: jsonBody(createPermissionGroupSchema) },
      responses: {
        201: jsonResponse('The created template', permissionGroupSchema),
        400: errorResponse('Invalid body, group or permission'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        409: errorResponse('A role template with that name already exists'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${groups}/{groupId}`,
      tags,
      summary: 'One role template with its selection (owner only)',
      security: [{ bearerAuth: [] }],
      request: { params: groupParam },
      responses: {
        200: jsonResponse('The template', permissionGroupSchema),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Not one of this org’s role templates'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `${groups}/{groupId}`,
      tags,
      summary: 'Rename a role template and/or replace what it grants (owner only)',
      description:
        'Send `groupIds` and `permissionIds` together to replace the contents in full; omit ' +
        'both to leave them. Everyone holding the template picks up the change on their next ' +
        'request. A rename also relabels members who hold it and still carry its old name.',
      security: [{ bearerAuth: [] }],
      request: { params: groupParam, body: jsonBody(updatePermissionGroupSchema) },
      responses: {
        200: jsonResponse('The updated template', permissionGroupSchema),
        400: errorResponse(
          'Invalid body, group, permission, or the template would include itself',
        ),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Not one of this org’s role templates'),
        409: errorResponse('A role template with that name already exists'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'delete',
      path: `${groups}/{groupId}`,
      tags,
      summary: 'Delete an unused role template (owner only)',
      description:
        'Refused with 409 `ROLE_TEMPLATE_IN_USE` (and `details.memberCount`) while any member ' +
        'holds it. System groups cannot be deleted and read as 404.',
      security: [{ bearerAuth: [] }],
      request: { params: groupParam },
      responses: {
        204: { description: 'Deleted' },
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not the org owner'),
        404: errorResponse('Not one of this org’s role templates'),
        409: errorResponse('Members still hold this template'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
