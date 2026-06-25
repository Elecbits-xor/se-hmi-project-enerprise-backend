import {
  boolean,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { overrideEffect, portalType, roleType } from './enums.js';
import { memberships } from './identity.js';

/**
 * LAYER 2 — PERMISSIONS (fully dynamic)
 * modules · module_actions · role_permissions · membership_permission_overrides
 * Structure is fixed; modules/actions/defaults/overrides are all data (rows).
 */

// 4. modules — functional areas of the product.
export const modules = pgTable('modules', {
  key: text('key').primaryKey(), // 'component_sourcing', 'pcb_fabrication', ...
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 5. module_actions — actions available within a module. `full_access` is a wildcard.
export const moduleActions = pgTable(
  'module_actions',
  {
    moduleKey: text('module_key')
      .notNull()
      .references(() => modules.key, { onDelete: 'cascade' }),
    actionKey: text('action_key').notNull(),
    label: text('label').notNull(),
    isExtra: boolean('is_extra').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.moduleKey, t.actionKey] })],
);

// 6. role_permissions — default permission set per role, per portal.
export const rolePermissions = pgTable(
  'role_permissions',
  {
    role: roleType('role').notNull(),
    portal: portalType('portal').notNull(),
    moduleKey: text('module_key').notNull(),
    actionKey: text('action_key').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.role, t.portal, t.moduleKey, t.actionKey] }),
    foreignKey({
      columns: [t.moduleKey, t.actionKey],
      foreignColumns: [moduleActions.moduleKey, moduleActions.actionKey],
    }).onDelete('cascade'),
  ],
);

// 7. membership_permission_overrides — per-person grants/revokes.
export const membershipPermissionOverrides = pgTable(
  'membership_permission_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    moduleKey: text('module_key').notNull(),
    actionKey: text('action_key').notNull(),
    effect: overrideEffect('effect').notNull(),
    grantedBy: uuid('granted_by').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('mpo_membership_module_action_uq').on(
      t.membershipId,
      t.moduleKey,
      t.actionKey,
    ),
    foreignKey({
      columns: [t.moduleKey, t.actionKey],
      foreignColumns: [moduleActions.moduleKey, moduleActions.actionKey],
    }).onDelete('cascade'),
  ],
);
