import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { membershipStatus, portalType, roleType } from './enums.js';

/**
 * LAYER 1 — IDENTITY & TENANCY
 * organizations · users · memberships
 * Mirrors migrations/0001_init.sql. The SQL is the source of truth; this is the
 * typed view of it for the query builder.
 */

// 1. organizations — one row per company; the tenant boundary.
export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(), // normalized name; signup dedupe key
  isPlatformOwner: boolean('is_platform_owner').notNull().default(false),
  isCustomerCapable: boolean('is_customer_capable').notNull().default(false), // derived cache
  isVendorCapable: boolean('is_vendor_capable').notNull().default(false), // derived cache
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// 2. users — one row per human, identified globally by email. No org/role here.
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'), // null if SSO-only
  fullName: text('full_name'),
  isActive: boolean('is_active').notNull().default(true),
  mustResetPassword: boolean('must_reset_password').notNull().default(false),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// 3. memberships — user ↔ org ↔ portal ↔ role. The core of the model.
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    portal: portalType('portal').notNull(),
    role: roleType('role').notNull().default('member'),
    status: membershipStatus('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('memberships_user_org_portal_uq').on(t.userId, t.orgId, t.portal),
    index('idx_memberships_org_portal').on(t.orgId, t.portal),
    index('idx_memberships_user').on(t.userId),
  ],
);
