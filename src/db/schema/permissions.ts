import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { portalType } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * The permission model (docs/permissions/permission-approach-architecture.md): per-API
 * permissions, managed groups that can nest, permission-to-permission dependencies, and
 * inline grants straight onto a membership.
 *
 * Seeded rows carry STABLE TEXT ids (`perm_customer_po_view`, `grp_customer_bom`) rather
 * than uuids, which is what lets the seed be an idempotent upsert-by-id and lets route code
 * reference a permission without a lookup. Custom, org-owned groups have no seed file to be
 * stable against, so they generate their own id.
 *
 * Everything here is portal-scoped. The customer portal's `po:view` and the vendor portal's
 * `po:view` are different capabilities on different routes, so they are different rows —
 * hence uniqueness on `(key, portal_type)` rather than on `key` alone.
 */

// permissions — the capabilities that exist, one row per (key, portal).
export const permissions = pgTable(
  'permissions',
  {
    id: text('id').primaryKey(), // stable seed id, e.g. `perm_customer_po_view`
    key: text('key').notNull(), // `${resource}:${action}` — what route code checks
    // The split halves of `key`, stored rather than parsed so the hierarchy UI (and any
    // future "everything on this resource" query) can group without string surgery.
    resource: text('resource').notNull(),
    action: text('action').notNull(),
    portalType: portalType('portal_type').notNull(),
    description: text('description'),
  },
  (t) => [unique('permissions_key_portal_uq').on(t.key, t.portalType)],
);

// permission_groups — reusable bundles. `org_id` NULL is a system group every org sees; set
// is a custom group only that org may see and assign.
export const permissionGroups = pgTable(
  'permission_groups',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => `grp_${randomUUID()}`),
    key: text('key').notNull(),
    name: text('name').notNull(), // UI label
    portalType: portalType('portal_type').notNull(),
    // Cascade so an org's custom groups can't outlive the org, matching how memberships
    // already go. System groups (NULL) are untouched by any org deletion.
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
    description: text('description'),
  },
  (t) => [
    // NULLS NOT DISTINCT is what makes this constraint bite on SYSTEM groups: by default
    // Postgres treats every NULL org_id as a distinct value, so two system groups could
    // share a key and portal — and then the seed's upsert would have no single row to aim at.
    unique('permission_groups_key_portal_org_uq')
      .on(t.key, t.portalType, t.orgId)
      .nullsNotDistinct(),
  ],
);

// permission_group_children — the hierarchy: which group includes which other group.
export const permissionGroupChildren = pgTable(
  'permission_group_children',
  {
    parentGroupId: text('parent_group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
    childGroupId: text('child_group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.parentGroupId, t.childGroupId] }),
    // Direct self-inclusion is the one cycle SQL can rule out cheaply. Longer cycles
    // (A -> B -> A) are rejected by the seed validator and the service layer; the resolver's
    // UNION also terminates on one rather than looping forever.
    check('pgc_no_self_include', sql`${t.parentGroupId} <> ${t.childGroupId}`),
    // The resolver walks this edge parent -> child, but detaching or deleting a group needs
    // the reverse direction, which the primary key's leading column can't serve.
    index('idx_pgc_child_group').on(t.childGroupId),
  ],
);

// permission_group_permissions — the permissions a group holds DIRECTLY (not via children).
export const permissionGroupPermissions = pgTable(
  'permission_group_permissions',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.permissionId] })],
);

/**
 * permission_dependencies — `permission_id` is unusable without `depends_on_permission_id`,
 * so granting the first implies the second wherever it came from.
 *
 * Deliberately NOT modelled as a group: a dependency is a correctness rule on the permission
 * itself and applies to inline grants too, while a group is how an owner chooses to organize
 * access. Both sides must be in the same portal (enforced at write time).
 */
export const permissionDependencies = pgTable(
  'permission_dependencies',
  {
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    dependsOnPermissionId: text('depends_on_permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.permissionId, t.dependsOnPermissionId] }),
    check('pd_no_self_dependency', sql`${t.permissionId} <> ${t.dependsOnPermissionId}`),
    // Same story as the hierarchy index: the recursion reads permission -> depends_on, and
    // "what requires this?" reads the other way.
    index('idx_pd_depends_on').on(t.dependsOnPermissionId),
  ],
);

/**
 * membership_groups — group assignment BY REFERENCE. Nothing is expanded or copied here, so
 * editing a group's contents changes access for every membership holding it (or holding a
 * parent of it) on the next resolve. Normally only the top-most ticked groups are stored.
 */
export const membershipGroups = pgTable(
  'membership_groups',
  {
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    groupId: text('group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.groupId] })],
);

// membership_permissions — inline grants, for the exception a whole group would over-serve
// (give Sarah `bom:upload` without the BOM group's `bom:delete`).
export const membershipPermissions = pgTable(
  'membership_permissions',
  {
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.permissionId] })],
);

export type PermissionRow = typeof permissions.$inferSelect;
export type PermissionGroupRow = typeof permissionGroups.$inferSelect;
export type PermissionGroupChildRow = typeof permissionGroupChildren.$inferSelect;
export type PermissionGroupPermissionRow = typeof permissionGroupPermissions.$inferSelect;
export type PermissionDependencyRow = typeof permissionDependencies.$inferSelect;
export type MembershipGroupRow = typeof membershipGroups.$inferSelect;
export type MembershipPermissionRow = typeof membershipPermissions.$inferSelect;
