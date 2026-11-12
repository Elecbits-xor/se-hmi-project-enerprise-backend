import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership, requireOwner } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { permissionsController } from './permissions.controller.js';
import {
  accessSelectionSchema,
  createPermissionGroupSchema,
  updatePermissionGroupSchema,
} from './permissions.schema.js';

/**
 * The permission catalogue, mounted at /api/v1/{portal}/orgs/:orgId/permissions.
 *
 *   GET /hierarchy  -> 200 PermissionHierarchy   (the tree an owner picks from)
 *   GET /me         -> 200 MyPermissions         (what the caller themselves may do)
 *
 * Deliberately open to ANY member of the org, not just owners. The tree is what lets the UI
 * say which permission a member is missing instead of showing a bare 403 — it discloses
 * nothing a member can't already infer from the buttons they have. `/me` is what the client's
 * `useMyPermissions` reads to decide what a member may do on screens such as the box build
 * client quote feedback and the Xoro switch. The face is bound by `loadMembership`, so a member
 * only ever sees their own portal's catalogue.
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
 *
 * Owner-only: handing out access is the owner's job.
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
/**
 * Role templates — this org's custom permission groups — mounted at
 * /api/v1/{portal}/orgs/:orgId/permission-groups.
 *
 *   GET    /           -> 200 PermissionGroupList
 *   POST   /           { name, description?, groupIds, permissionIds }  -> 201 PermissionGroup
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
permissionGroupsRoutes.patch(
  '/:groupId',
  validateBody(updatePermissionGroupSchema),
  permissionsController.updateGroup,
);
permissionGroupsRoutes.delete('/:groupId', permissionsController.deleteGroup);
