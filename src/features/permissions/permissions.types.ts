import type { OrgFace, PortalType } from '../../shared/constants/constants.js';
import type { z } from '../../shared/zod.js';
import type { MembersRepository } from '../members/members.repository.js';
import type { createPermissionsRepository } from './permissions.repository.js';
import type {
  accessSelectionSchema,
  assignFromGroupSchema,
  createPermissionGroupSchema,
  memberAccessSchema,
  myPermissionsSchema,
  permissionGroupListSchema,
  permissionGroupSchema,
  permissionHierarchySchema,
  permissionNodeSchema,
  roleNamesSchema,
  updatePermissionGroupSchema,
} from './permissions.schema.js';
import type { createPermissionsService } from './permissions.service.js';
import type { seedSchema } from './seed/permission-seed.js';

/**
 * Every type in the permissions module, in one place. Request and response types are inferred
 * from the Zod schemas so the type, the runtime shape and the OpenAPI docs share one
 * definition; the rest describe rows, inputs and outcomes inside the module.
 */

// ── Requests and responses (inferred from permissions.schema.ts) ──────────────────────────

export type AccessSelectionInput = z.infer<typeof accessSelectionSchema>;
export type PermissionNode = z.infer<typeof permissionNodeSchema>;
export type PermissionHierarchy = z.infer<typeof permissionHierarchySchema>;
export type MyPermissions = z.infer<typeof myPermissionsSchema>;
export type MemberAccess = z.infer<typeof memberAccessSchema>;
export type RoleNames = z.infer<typeof roleNamesSchema>;
export type CreatePermissionGroupInput = z.infer<typeof createPermissionGroupSchema>;
export type UpdatePermissionGroupInput = z.infer<typeof updatePermissionGroupSchema>;
export type AssignFromGroupInput = z.infer<typeof assignFromGroupSchema>;
export type PermissionGroup = z.infer<typeof permissionGroupSchema>;
export type PermissionGroupList = z.infer<typeof permissionGroupListSchema>;

/**
 * A group in the hierarchy tree. Hand-written because the schema is recursive — `z.infer`
 * cannot tie its own knot, so `groupNodeSchema` is annotated with this instead.
 */
export type GroupNode = {
  id: string;
  key: string;
  name: string;
  type: 'group';
  description: string;
  scope: 'system' | 'custom';
  orgId: string | null;
  children: (GroupNode | PermissionNode)[];
};

// ── Access ────────────────────────────────────────────────────────────────────────────────

/**
 * Access as it is stored and passed around: the ticked groups (roots only) and the inline
 * permissions they don't already cover.
 */
export type AccessSelection = {
  groupIds: string[];
  permissionIds: string[];
};

/** The caller's membership with its portal narrowed to an org face — what the routes act as. */
export type OrgMembership = {
  membershipId: string;
  orgId: string;
  portalType: OrgFace;
  role: string;
  isOwner: boolean;
};

// ── Rows ──────────────────────────────────────────────────────────────────────────────────

/** A permission row as the hierarchy view needs it. */
export type PermissionDetailRow = {
  id: string;
  key: string;
  resource: string;
  action: string;
  description: string | null;
};

/** A group row plus its scope — `orgId === null` is a system group every org sees. */
export type GroupRow = {
  id: string;
  key: string;
  name: string;
  orgId: string | null;
  description: string | null;
};

/** A member who holds a permission, with what's needed to reach them. */
export type PermissionHolderRow = {
  membershipId: string;
  orgId: string;
  portalType: PortalType;
  email: string;
  fullName: string | null;
};

/** One hierarchy edge: `parentGroupId` includes `childGroupId`. */
export type GroupChildEdge = {
  parentGroupId: string;
  childGroupId: string;
};

/** One permission a group holds directly. */
export type GroupPermissionEdge = {
  groupId: string;
  permissionId: string;
};

/** `permissionId` is unusable without `dependsOnPermissionId`. */
export type DependencyEdge = {
  permissionId: string;
  dependsOnPermissionId: string;
};

// ── Repository inputs and outcomes ────────────────────────────────────────────────────────

/** One level of a graph walk: the ids one step on from the frontier. */
export type WalkStep = (frontier: string[]) => Promise<string[]>;

/** A new role template: the org-owned group and its ticked contents. */
export type CreateCustomGroupInput = AccessSelection & {
  key: string;
  name: string;
  description: string | null;
  orgId: string;
  portalType: OrgFace;
};

/** `key_taken`: another template already slugs to the same key. */
export type CreateCustomGroupOutcome = { id: string } | { reason: 'key_taken' };

/**
 * An edit to a role template. `contents` undefined leaves them alone; defined, it is the full
 * new set. `name` carries the old name too, so members still wearing it follow the rename.
 */
export type UpdateCustomGroupInput = {
  name?: { from: string; to: string; key: string };
  description?: string | null;
  contents?: AccessSelection;
  ownerRole: string;
};

/** The columns of a template row an edit may change. */
export type CustomGroupChanges = {
  name?: string;
  key?: string;
  description?: string | null;
};

export type UpdateCustomGroupOutcome = { ok: true } | { reason: 'key_taken' };

export type DeleteCustomGroupOutcome =
  | { ok: true }
  | { reason: 'not_found' }
  | { reason: 'in_use'; count: number };

// ── Tree building (permissions.dto.ts) ────────────────────────────────────────────────────

/**
 * The permission-to-routes map, keyed by permission key.
 *
 * `routes` is informational — the authoritative mapping is the `checkPermission(key)` call in
 * each route file, so this exists only so the admin UI can say what a permission covers. It is
 * deliberately not a table: a route that moves would leave a stale row nobody would notice,
 * whereas this is read at build time from the same constant the routes use.
 */
export type RouteMap = ReadonlyMap<string, readonly string[]>;

/** What the tree builder needs: the rows, already loaded, plus the lookup maps. */
export type HierarchyInput = {
  groups: readonly GroupRow[];
  permissions: readonly PermissionDetailRow[];
  groupChildren: readonly GroupChildEdge[];
  groupPermissions: readonly GroupPermissionEdge[];
  dependencies: readonly DependencyEdge[];
  routes: RouteMap;
  /**
   * Groups still built into the forest (so a held `standard-access` expands to ticks) but the
   * client must not render them as folders — see `HIDDEN_GROUP_KEYS`.
   */
  hiddenGroupKeys: ReadonlySet<string>;
};

// ── Seed (seed/permission-seed.ts) ────────────────────────────────────────────────────────

export type PermissionSeed = z.infer<typeof seedSchema>;
export type SeedPermission = PermissionSeed['permissions'][number];
export type SeedPermissionGroup = PermissionSeed['permissionGroups'][number];

// ── Factories ─────────────────────────────────────────────────────────────────────────────

export type PermissionsRepository = ReturnType<typeof createPermissionsRepository>;
export type PermissionsService = ReturnType<typeof createPermissionsService>;

/** What the service is built from. */
export type PermissionsServiceDeps = {
  repo: PermissionsRepository;
  members: MembersRepository;
};
