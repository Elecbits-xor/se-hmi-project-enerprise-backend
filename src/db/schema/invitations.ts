import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { invitationStatus, portalType } from './enums.js';
import { memberships, organizations } from './identity.js';
import { DEFAULT_INVITATION_STATUS } from '../../shared/constants/constants.js';

/**
 * invitations — an owner's pending offer for someone to join their org at a role.
 *
 * Only the token *hash* is stored; the raw token travels in the email link, so a
 * DB leak can't be used to accept invitations. A partial unique index enforces at
 * most one *pending* invitation per (org, email) — re-inviting revokes the old one.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(), // invitee, stored lowercased
    // Free-text role name the owner typed (`Procurement Lead`). A label only — never 'owner',
    // which is reserved and reachable solely through the make-owner action.
    role: text('role').notNull(),
    // The access the owner picked in the invite dialog, carried so the membership is created
    // with its role AND its permissions in one accept. Ids of permission_groups /
    // permissions rows; text, matching those tables' stable seed ids. Both are re-validated
    // on accept, because a group may have been deleted or the org may have changed portal
    // since the invite was sent. Empty means "give them the portal's Standard Access".
    groupIds: text('group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    permissionIds: text('permission_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // The face the invitee joins — set at create time from the inviting owner's portal, and
    // used at accept (NOT the tree the accept arrives on), so an invite always joins the face
    // it was sent for. Defaults 'customer' to backfill rows from before this column existed
    // (invitations were customer-only then); the app always sets it explicitly.
    portalType: portalType('portal_type').notNull().default('customer'),
    tokenHash: text('token_hash').notNull().unique(), // sha256 of the raw token
    status: invitationStatus('status').notNull().default(DEFAULT_INVITATION_STATUS),
    invitedByMembershipId: uuid('invited_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_invitations_org').on(t.orgId),
    index('idx_invitations_email').on(t.email),
    // At most one pending invite per (org, email, PORTAL) — per face, not per org, so the
    // same email can hold a pending customer AND a pending vendor invite for one org.
    uniqueIndex('invitations_org_email_portal_pending_uq')
      .on(t.orgId, t.email, t.portalType)
      .where(sql`status = 'pending'`),
  ],
);
