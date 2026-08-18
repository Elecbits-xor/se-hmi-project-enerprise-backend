import { sql } from 'drizzle-orm';
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { orgInviteRole, orgInviteStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { orgRelationships } from './relationships.js';
import { DEFAULT_ORG_INVITE_STATUS } from '../../shared/constants/constants.js';

/**
 * org_invites — a pending offer from one org to bring another (not-yet-on-platform) org
 * into a relationship.
 *
 * Generic on purpose so every direction reuses one table: `inviter_org_id` is whoever
 * sends the invite, and `invitee_role` is what the invited org will BE in the resulting
 * link — 'vendor' (a customer inviting a supplier, today's case) or 'customer' (a vendor
 * inviting a buyer, later). An org already on the platform is linked directly in
 * org_relationships instead; this table is only the onboarding path for a new org.
 *
 * `services` is the inviter's requested capabilities (the "Services Required" selection),
 * kept so the platform can verify them against the vendor's real capabilities at approval.
 *
 * Only the token *hash* is stored; the raw token travels in the onboarding link, so a DB
 * leak can't accept an invite. A partial unique index enforces one *pending* invite per
 * (inviter, email, role) — re-inviting revokes the old one (mirrors the invitations table).
 */
export const orgInvites = pgTable(
  'org_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inviterOrgId: uuid('inviter_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    inviteeRole: orgInviteRole('invitee_role').notNull(),
    email: text('email').notNull(), // invitee contact, stored lowercased
    // The inviter's requested services (free string array — not tied to an enum, so the
    // option set can change without a migration). Verified against the vendor at approval.
    services: jsonb('services')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    tokenHash: text('token_hash').notNull().unique(), // sha256 of the raw onboarding token
    status: orgInviteStatus('status').notNull().default(DEFAULT_ORG_INVITE_STATUS),
    invitedByMembershipId: uuid('invited_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // The org the invitee CHOSE to connect through — either an existing org they own/belong to,
    // or a brand-new one they created while accepting (e.g. invite bob@newvendor.com, Bob makes
    // "NewVendor Pvt Ltd", and we store that org's id here). "Selected", not "accepted", because
    // a member can pick the org before the link exists — the owner's finalize is a separate step.
    // Null until the invitee selects. Traces an invite to the org (and relationship) it produced.
    selectedOrgId: uuid('selected_org_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    // Which membership finalized the invite into a relationship — always an OWNER of
    // selected_org_id (a member selecting doesn't finalize; an owner both selects and finalizes).
    // Null until accepted; lets the UI show who accepted on the invitee side.
    acceptedByMembershipId: uuid('accepted_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    // The org_relationships row this invite produced, set when it reaches 'accepted'. Ties the
    // invite to its link so either can be traced from the other. Null until accepted.
    orgRelationshipId: uuid('org_relationship_id').references(() => orgRelationships.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_org_invites_inviter').on(t.inviterOrgId),
    index('idx_org_invites_email').on(t.email),
    // At most one pending invite per (inviter, email, role); re-inviting revokes the old.
    uniqueIndex('org_invites_inviter_email_role_pending_uq')
      .on(t.inviterOrgId, t.email, t.inviteeRole)
      .where(sql`status = 'pending'`),
  ],
);

export type OrgInviteRow = typeof orgInvites.$inferSelect;
