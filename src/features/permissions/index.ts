/**
 * Public surface of the permissions module: the three routers and the OpenAPI registration.
 *
 * The routers mount on both org trees — the catalogue is per FACE, and the face comes from the
 * caller's membership rather than the mount, so one set of routers serves customer and vendor.
 *
 * `checkPermission` in `middleware/authorize.ts` reaches past this and imports the repository
 * directly: the gate runs on every org-scoped route, and importing the feature's surface would
 * pull the routers (and Express) into the middleware's graph.
 */
export {
  memberAccessRoutes,
  permissionGroupsRoutes,
  permissionsRoutes,
  roleNamesRoutes,
} from './permissions.routes.js';
export { registerPermissionsDocs } from './permissions.docs.js';
export type {
  EffectivePermissions,
  MemberAccess,
  MyPermissions,
  PermissionGroup,
  PermissionGroupList,
  PermissionHierarchy,
  RoleNames,
} from './permissions.schema.js';
