import {
  ORG_FACES,
  ROLE_NAME_MAX_LENGTH,
  ROLE_NAME_MIN_LENGTH,
  isOwnerRole,
  normaliseRoleName,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request + response schemas for the permissions routes, and the shared role-name validator
 * every feature that accepts a typed role reuses.
 *
 * The hierarchy response is the interesting one: it is a recursive tree, so the group node
 * schema refers to itself through a getter (Zod 4's recursion form) rather than `z.lazy`.
 */

/**
 * A role name an owner may type: `admin`, `member`, or any custom label (`Buyer`). The one rule
 * is that it may not be `owner`: that role is reachable only through the make-owner action, so
 * accepting it here would turn "rename yourself" into a privilege escalation. Case-insensitive,
 * because `Owner` would escalate just as well as `owner`.
 *
 * Normalised first (trimmed, spaces collapsed, built-in names lower-cased) so ` Buyer ` can't
 * smuggle in a name the DB's role check would then reject, and `Admin` is stored as `admin`.
 */
export const roleNameSchema = z
  .string()
  .transform(normaliseRoleName)
  .refine((name) => name.length >= ROLE_NAME_MIN_LENGTH, {
    message: 'Role name is required',
  })
  .refine((name) => name.length <= ROLE_NAME_MAX_LENGTH, {
    message: `Role name must be at most ${ROLE_NAME_MAX_LENGTH} characters`,
  })
  .refine((name) => !isOwnerRole(name), {
    message: 'The owner role cannot be assigned by name; transfer ownership instead',
  });

/** The access ids an owner picks — group ids plus the inline permissions they add on top. */
export const accessSelectionSchema = z
  .object({
    // The smallest set of fully selected groups. The client sends roots only: nothing is
    // expanded here, because resolution walks the hierarchy on every read (see the
    // repository's CTE), so storing descendants would duplicate a fact that can change.
    groupIds: z.array(z.string().min(1)).default([]),
    // Individually ticked permissions the chosen groups don't already cover. Dependencies are
    // never sent — they are implied at resolve time, not stored.
    permissionIds: z.array(z.string().min(1)).default([]),
  })
  .strict();

export type AccessSelectionInput = z.infer<typeof accessSelectionSchema>;

/** A permission leaf in the hierarchy tree. */
export const permissionNodeSchema = z
  .object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    type: z.literal('permission'),
    resource: z.string(),
    action: z.string(),
    description: z.string(),
    // Informational: the routes this permission gates, for the admin UI's tooltip. The
    // authoritative mapping is the `checkPermission` call in the route file, not this list.
    routes: z.array(z.string()),
    // Permission KEYS this one cannot work without. The UI shows them ticked and locked; the
    // resolver adds them regardless of what was stored.
    dependsOn: z.array(z.string()),
  })
  .openapi('PermissionNode');

export type PermissionNode = z.infer<typeof permissionNodeSchema>;

/**
 * A group in the hierarchy tree. `children` mixes groups and permissions in one array,
 * discriminated by `type` — a group's children can be either, or both.
 *
 * The recursion is expressed with a getter and an explicit annotation, which is what Zod 4
 * needs to type a self-referential schema; `z.ZodType` on the annotation keeps the inferred
 * `children` from collapsing to `any`.
 */
export const groupNodeSchema: z.ZodType<GroupNode> = z
  .object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    type: z.literal('group'),
    description: z.string(),
    // Derived from `orgId`: `system` ships with the product, `custom` belongs to one org.
    scope: z.enum(['system', 'custom']),
    orgId: z.string().uuid().nullable(),
    get children() {
      return z.array(z.union([groupNodeSchema, permissionNodeSchema]));
    },
  })
  .openapi('PermissionGroupNode');

/** Hand-written because the schema is recursive — `z.infer` cannot tie its own knot. */
export interface GroupNode {
  id: string;
  key: string;
  name: string;
  type: 'group';
  description: string;
  scope: 'system' | 'custom';
  orgId: string | null;
  children: (GroupNode | PermissionNode)[];
}

/**
 * The catalogue an owner picks access from: the portal's system groups plus this org's custom
 * ones, as a forest of top-level groups.
 */
export const permissionHierarchySchema = z
  .object({
    portalType: z.enum(ORG_FACES),
    groups: z.array(groupNodeSchema),
  })
  .openapi('PermissionHierarchy');

export type PermissionHierarchy = z.infer<typeof permissionHierarchySchema>;

/** What the caller themselves can do — the client's `useCan` source. */
export const myPermissionsSchema = z
  .object({
    // Owners bypass every check, so their `permissions` list is empty rather than the whole
    // catalogue. A client must read this flag first; an empty list alone means nothing.
    isOwner: z.boolean(),
    role: z.string(),
    permissions: z.array(z.string()),
  })
  .openapi('MyPermissions');

export type MyPermissions = z.infer<typeof myPermissionsSchema>;

/** A membership's STORED access — what was ticked, echoing what a PUT would send. */
export const memberAccessSchema = z
  .object({
    membershipId: z.string().uuid(),
    role: z.string(),
    isOwner: z.boolean(),
    groupIds: z.array(z.string()),
    permissionIds: z.array(z.string()),
  })
  .openapi('MemberAccess');

export type MemberAccess = z.infer<typeof memberAccessSchema>;

/** Why a membership holds one permission. Several sources can grant the same key. */
export const permissionSourceSchema = z
  .discriminatedUnion('type', [
    // Reached through a group the membership holds, possibly nested below it.
    z.object({
      type: z.literal('group'),
      groupId: z.string(),
      groupName: z.string(),
    }),
    // Ticked directly on this membership.
    z.object({ type: z.literal('inline') }),
    // Implied by another permission the membership holds; `requiredBy` is that key.
    z.object({ type: z.literal('dependency'), requiredBy: z.string() }),
  ])
  .openapi('PermissionSource');

/**
 * The audit view: every effective permission with its provenance. Informational — the gate
 * reads the resolved key set, not this.
 */
export const effectivePermissionsSchema = z
  .object({
    membershipId: z.string().uuid(),
    isOwner: z.boolean(),
    permissions: z.array(
      z.object({ key: z.string(), sources: z.array(permissionSourceSchema) }),
    ),
  })
  .openapi('EffectivePermissions');

export type EffectivePermissions = z.infer<typeof effectivePermissionsSchema>;

/** The role names already in use on this (org, portal), for the invite dialog's suggestions. */
export const roleNamesSchema = z
  .object({ roles: z.array(z.string()) })
  .openapi('RoleNames');

export type RoleNames = z.infer<typeof roleNamesSchema>;

/**
 * Create a role template: an org-scoped custom group, assigned to nobody yet.
 *
 * The name goes through `roleNameSchema` because the template's name IS the role label a member
 * gets when it is applied to them — so it obeys the same rules, `owner` included. The selection
 * is the member-access one verbatim; an empty one is kept empty (a template with no access yet),
 * not replaced with Standard Access, which is a default for people, not for templates.
 */
export const createPermissionGroupSchema = accessSelectionSchema
  .extend({
    name: roleNameSchema,
    description: z.string().trim().max(500).optional(),
  })
  .strict();

export type CreatePermissionGroupInput = z.infer<typeof createPermissionGroupSchema>;

/**
 * Edit a role template. Every field is optional, but the two selection arrays travel together:
 * the PATCH replaces the template's contents in full, like `PUT /members/:id/access`, so half a
 * selection would silently clear the other half.
 */
export const updatePermissionGroupSchema = z
  .object({
    name: roleNameSchema.optional(),
    description: z.string().trim().max(500).optional(),
    groupIds: z.array(z.string().min(1)).optional(),
    permissionIds: z.array(z.string().min(1)).optional(),
  })
  .strict()
  .refine(
    (body) => (body.groupIds === undefined) === (body.permissionIds === undefined),
    {
      message: 'groupIds and permissionIds must be sent together',
    },
  );

export type UpdatePermissionGroupInput = z.infer<typeof updatePermissionGroupSchema>;

/** Apply a role template to a member: their access becomes exactly that group, by reference. */
export const assignFromGroupSchema = z.object({ groupId: z.string().min(1) }).strict();

export type AssignFromGroupInput = z.infer<typeof assignFromGroupSchema>;

/**
 * A role template as an owner edits it: the group plus its STORED selection (ticked roots only,
 * the same shape a member's access reads back in).
 */
export const permissionGroupSchema = z
  .object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    description: z.string(),
    groupIds: z.array(z.string()),
    permissionIds: z.array(z.string()),
  })
  .openapi('PermissionGroup');

export type PermissionGroup = z.infer<typeof permissionGroupSchema>;

export const permissionGroupListSchema = z
  .object({ groups: z.array(permissionGroupSchema) })
  .openapi('PermissionGroupList');

export type PermissionGroupList = z.infer<typeof permissionGroupListSchema>;
