import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  uuid,
  unique,
  index,
} from 'drizzle-orm/pg-core';
import { portalType } from './enums.js';
import { LEGACY_DEFAULT_ROLE } from '../../shared/constants/constants.js';

// organizations — one row per company; the tenant boundary.
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(), // normalized name; signup dedupe key
    // Company-profile metadata — all optional, filled in after signup. Free text
    // (including annualTurnover, which the UI presents as a range label like
    // "25-100Cr", and legalEntity, a type such as "Pvt Ltd"); no enum on the DB so
    // the picklists can change without a migration.
    legalEntity: text('legal_entity'),
    industry: text('industry'),
    website: text('website'),
    description: text('description'),
    annualTurnover: text('annual_turnover'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Trigram GIN indexes for the platform org-list substring search (name ILIKE '%q%' OR
    // slug ILIKE '%q%'). A leading wildcard can't use a btree — the slug's unique btree
    // included — so trigram is what makes the search index-backed. Separate per column so
    // the OR can BitmapOr the two. Requires the pg_trgm extension (enabled in 0023).
    index('idx_organizations_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('idx_organizations_slug_trgm').using('gin', sql`${t.slug} gin_trgm_ops`),
  ],
);

// users — one row per human, identified globally by email. No org/role here.
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  cognitoSub: text('cognito_sub').unique(), // links to the AWS Cognito identity
  passwordHash: text('password_hash'), // unused under Cognito; kept for history
  fullName: text('full_name'),
  isActive: boolean('is_active').notNull().default(true),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// memberships — user ↔ org ↔ portal_type ↔ role. The core of the model.
// portal_type lives here, not on the org: that's what lets one company buy and sell
// at once — two rows, two faces, two independent roles.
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
    portalType: portalType('portal_type').notNull(),
    // Free text, not an enum: the owner types the role name (`Procurement Lead`), so the set
    // is open and a new one must not need a migration. It is a LABEL — access comes from
    // membership_groups / membership_permissions, never from this string. 'owner' is the one
    // reserved value, and it bypasses every permission check.
    //
    // The default stays lower-case `member` because that is the value migration 0090 set and
    // every pre-permissions row already carries. New members get their role from the invite
    // (or `DEFAULT_ROLE_NAME`); this default only catches a direct insert that names none.
    role: text('role').notNull().default(LEGACY_DEFAULT_ROLE),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One per face, not per org. Every ON CONFLICT here must name all three columns
    // or Postgres matches no constraint.
    unique('memberships_user_org_portal_uq').on(t.userId, t.orgId, t.portalType),
    // Free text still has to be a role name and not a paragraph or an empty string. The Zod
    // schema trims and collapses spaces first; this is the backstop for whatever path writes.
    check('memberships_role_len_chk', sql`char_length(${t.role}) BETWEEN 1 AND 50`),
    // Serves "the customer-side admins of org X".
    index('idx_memberships_org_portal').on(t.orgId, t.portalType),
    index('idx_memberships_user').on(t.userId),
  ],
);
