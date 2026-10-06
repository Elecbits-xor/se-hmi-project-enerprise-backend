import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  uuid,
  unique,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { portalType } from './enums.js';
import { DEFAULT_ROLE_NAME } from '../../shared/constants/constants.js';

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
    /**
     * Two characters taken from the name the first time this org is given a material or
     * stock-transaction number (`EL` for Elecbits), then never changed.
     *
     * Printed inside those codes (`CPN-EL-000001`) so a label says which company it belongs
     * to. Frozen on purpose: a later rename must not rewrite numbers already on reels and
     * paperwork. Null until the first allocation. Unique because two orgs that both start
     * with EL cannot share one printed pair — the second is given the next free pair.
     */
    shortCode: text('short_code').unique(),
    /**
     * Whether this org's people may use the admin portal — one front door over both of the
     * org's own faces, so someone who is both a customer and a vendor member needn't switch
     * portals. Grants no access of its own: the caller still needs both memberships, and each
     * action is checked against the face it belongs to. Off by default and turned on per org
     * by the platform, since only a few orgs are meant to have it.
     */
    adminPortalEnabled: boolean('admin_portal_enabled').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'organizations_short_code_chk',
      sql`${t.shortCode} IS NULL OR ${t.shortCode} ~ '^[A-Z0-9]{2}$'`,
    ),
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
    // Free text, not an enum: `owner`, `admin`, `member`, or any custom label the owner types
    // (`Procurement Lead`), so the set is open and a new one must not need a migration. It is a
    // LABEL — access comes from membership_groups / membership_permissions, never from this
    // string. 'owner' is the one reserved value: it bypasses every permission check, and only
    // one membership per org face may hold it (`memberships_one_owner_uq`).
    role: text('role').notNull().default(DEFAULT_ROLE_NAME),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One per face, not per org. Every ON CONFLICT here must name all three columns
    // or Postgres matches no constraint.
    unique('memberships_user_org_portal_uq').on(t.userId, t.orgId, t.portalType),
    // Free text still has to be a role name and not a paragraph, an empty string or padded
    // with spaces. The built-in names (owner/admin/member) must be stored lower-case, so
    // `Owner` can never sit beside `owner` as a second, differently-spelled owner. Any other
    // text is allowed. The Zod schema normalises first; this is the backstop for any writer.
    check(
      'memberships_role_chk',
      sql`char_length(${t.role}) BETWEEN 1 AND 50 AND ${t.role} = btrim(${t.role}) AND (lower(${t.role}) NOT IN ('owner', 'admin', 'member') OR ${t.role} IN ('owner', 'admin', 'member'))`,
    ),
    // Exactly one owner per org face. Ownership moves only through the transfer action, which
    // demotes the old owner before promoting the new one inside one transaction.
    uniqueIndex('memberships_one_owner_uq')
      .on(t.orgId, t.portalType)
      .where(sql`${t.role} = 'owner'`),
    // Serves "the customer-side admins of org X".
    index('idx_memberships_org_portal').on(t.orgId, t.portalType),
    index('idx_memberships_user').on(t.userId),
  ],
);
