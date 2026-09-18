import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireOwner } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { permissionsController } from './permissions.controller.js';
import {
  accessSelectionSchema,
  assignFromGroupSchema,
  createPermissionGroupSchema,
  updatePermissionGroupSchema,
} from './permissions.schema.js';

/**
 * The permission catalogue, mounted at /api/v1/{portal}/orgs/:orgId/permissions.
 *
 *   GET /hierarchy  -> 200 PermissionHierarchy   (the tree an owner picks from)
 *   GET /me         -> 200 MyPermissions         (what the caller themselves may do)
 *
 * Deliberately open to ANY member of the org, not just owners. `/me` is what the client's
 * `useCan` reads on every page, and the tree is what lets the UI say which permission a
 * member is missing instead of showing a bare 403 — neither discloses anything a member
 * can't already infer from the buttons they have. The face is bound by `loadMembership`,
 * so a member only ever sees their own portal's catalogue.
 *
 * `mergeParams` so `:orgId` reaches `loadMembership`.
 */
export const permissionsRoutes = Router({ mergeParams: true });

permissionsRoutes.use(authenticate, loadMembership);

permissionsRoutes.get('/hierarchy', permissionsController.hierarchy);
permissionsRoutes.get('/me', permissionsController.me);

/**
 * A member's access, mounted at /api/v1/{portal}/orgs/:orgId/members — the same prefix as the
 * roster router.
 *
 *   GET /:membershipId/access                  -> 200 MemberAccess  (what was ticked)
 *   PUT /:membershipId/access   { groupIds, permissionIds }  -> 200 MemberAccess
 *   POST /:membershipId/access/from-group   { groupId }   -> 200 MemberAccess
 *   GET /:membershipId/effective-permissions   -> 200 EffectivePermissions
 *
 * Owner-only: handing out access is the owner's job, and the effective view names the groups
 * behind every key, which is a map of the org's whole access model.
 *
 * Auth is attached PER ROUTE rather than with `router.use`, and this router is mounted BEFORE
 * `membersRoutes`, for the reason organizations.routes.ts gives: sharing a prefix means a
 * request for the roster falls THROUGH here, and a router-level `.use` would run
 * `loadMembership` an extra time on every one of them.
 *
 * The PUT is a replace, not a merge — the body is the member's new access in full, which is
 * what makes the editor's save idempotent and lets an owner untick the last group.
 */
export const memberAccessRoutes = Router({ mergeParams: true });

memberAccessRoutes.get(
  '/:membershipId/access',
  authenticate,
  loadMembership,
  requireOwner,
  permissionsController.memberAccess,
);
memberAccessRoutes.put(
  '/:membershipId/access',
  authenticate,
  loadMembership,
  requireOwner,
  validateBody(accessSelectionSchema),
  permissionsController.replaceMemberAccess,
);
// Apply a role template: access becomes `{ groupIds: [groupId] }` and the role label becomes
// the template's name, in one write. `PUT .../access` with the same id grants the same access
// but leaves the label alone.
memberAccessRoutes.post(
  '/:membershipId/access/from-group',
  authenticate,
  loadMembership,
  requireOwner,
  validateBody(assignFromGroupSchema),
  permissionsController.assignFromGroup,
);
memberAccessRoutes.get(
  '/:membershipId/effective-permissions',
  authenticate,
  loadMembership,
  requireOwner,
  permissionsController.effectivePermissions,
);

/**
 * The role names in use on this (org, face), mounted at /api/v1/{portal}/orgs/:orgId/roles.
 *
 *   GET / -> 200 RoleNames
 *
 * Its own router rather than a path under `/permissions` because a role name is not a
 * permission — it is a free-text label, and this list exists only so the invite dialog can
 * suggest names an owner already uses instead of accumulating near-duplicates. Owner-only,
 * matching the invite flow that consumes it; `owner` itself is excluded by the service.
 */
export const roleNamesRoutes = Router({ mergeParams: true });

roleNamesRoutes.get(
  '/',
  authenticate,
  loadMembership,
  requireOwner,
  permissionsController.roleNames,
);

/**
 * Role templates — this org's custom permission groups — mounted at
 * /api/v1/{portal}/orgs/:orgId/permission-groups.
 *
 *   GET    /           -> 200 PermissionGroupList
 *   POST   /           { name, description?, groupIds, permissionIds }  -> 201 PermissionGroup
 *   GET    /:groupId   -> 200 PermissionGroup
 *   PATCH  /:groupId   { name?, description?, groupIds?, permissionIds? } -> 200 PermissionGroup
 *   DELETE /:groupId   -> 204, or 409 ROLE_TEMPLATE_IN_USE while anyone holds it
 *
 * A template is a named bundle an owner builds once and hands out many times. Members hold it
 * by reference (`membership_groups`), so editing it here changes access for everyone who has it.
 * System groups are never reachable through these routes — they read as 404.
 *
 * Owner-only, like every other write to the access model. Router-level `use` is fine here: the
 * prefix is this router's alone, so nothing falls through it.
 */
export const permissionGroupsRoutes = Router({ mergeParams: true });

permissionGroupsRoutes.use(authenticate, loadMembership, requireOwner);

permissionGroupsRoutes.get('/', permissionsController.listGroups);
permissionGroupsRoutes.post(
  '/',
  validateBody(createPermissionGroupSchema),
  permissionsController.createGroup,
);
permissionGroupsRoutes.get('/:groupId', permissionsController.getGroup);
permissionGroupsRoutes.patch(
  '/:groupId',
  validateBody(updatePermissionGroupSchema),
  permissionsController.updateGroup,
);
permissionGroupsRoutes.delete('/:groupId', permissionsController.deleteGroup);
