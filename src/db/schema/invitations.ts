import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { invitationStatus, roleType } from './enums.js';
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
    role: roleType('role').notNull(), // member | admin (never owner; enforced in app)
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
    uniqueIndex('invitations_org_email_pending_uq')
      .on(t.orgId, t.email)
      .where(sql`status = 'pending'`),
  ],
);
