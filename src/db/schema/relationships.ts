import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { portalType, relationshipStatus } from './enums.js';
import { memberships, organizations, users } from './identity.js';

/**
 * LAYER 3 — RELATIONSHIPS & AUDIT
 * org_relationships · relationship_invite_links · audit_log
 */

// 8. org_relationships — the customer↔vendor business link (many-to-many).
export const orgRelationships = pgTable(
  'org_relationships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerOrgId: uuid('customer_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    status: relationshipStatus('status').notNull().default('pending'),
    initiatedByPortal: portalType('initiated_by_portal').notNull(),
    confirmedBy: uuid('confirmed_by').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('org_relationships_customer_vendor_uq').on(t.customerOrgId, t.vendorOrgId),
    check('org_relationships_no_self_link', sql`${t.customerOrgId} <> ${t.vendorOrgId}`),
    index('idx_rel_customer').on(t.customerOrgId, t.status),
    index('idx_rel_vendor').on(t.vendorOrgId, t.status),
  ],
);

// 9. relationship_invite_links — signup link that onboards a new counterparty.
export const relationshipInviteLinks = pgTable(
  'relationship_invite_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invitingOrgId: uuid('inviting_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    inviteePortal: portalType('invitee_portal').notNull(),
    token: text('token').notNull().unique(), // store hashed
    createdBy: uuid('created_by').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('active'), // 'active' | 'disabled'
    maxUses: integer('max_uses'), // null = unlimited
    useCount: integer('use_count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }), // null = never
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_rel_links_org').on(t.invitingOrgId, t.status)],
);

// 10. audit_log — append-only record of every consequential action.
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    diff: jsonb('diff').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_org').on(t.orgId, t.createdAt),
    index('idx_audit_actor').on(t.actorUserId, t.createdAt),
  ],
);
