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
 * org_invites — a pending offer from one org to form a customer<->vendor link with the
 * person at an email address.
 *
 * Generic on purpose so every direction reuses one table: `inviter_org_id` is whoever
 * sends the invite, and `invitee_role` is what the invited side will BE in the resulting
 * link — 'vendor' (a customer inviting a supplier) or 'customer' (a vendor inviting a
 * buyer). The inviter supplies only an email; we deliberately do NOT resolve which orgs
 * that email belongs to, because an invite is addressed to a PERSON. They choose which of
 * their orgs to connect (or create one first) when accepting, so one row serves an invitee
 * who is already on the platform and one who isn't — there is no separate onboarding path.
 *
 * `services` is the inviter's requested capabilities (the "Services Required" selection),
 * kept so the platform can verify them against the vendor's real capabilities at approval.
 *
 * There is no token: the notification email carries no credential, and the invitee reaches
 * the invite by signing in, so the inbox is keyed by their email rather than by a link. A
 * partial unique index enforces one *pending* invite per (inviter, email, role) —
 * re-inviting revokes the old one (mirrors the invitations table).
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
    // The owner's incoming-invites query: invites a member routed to this org, awaiting
    // finalize (selected_org_id = their org). Sparse — most invites never reach it.
    index('idx_org_invites_selected_org').on(t.selectedOrgId),
    // At most one pending invite per (inviter, email, role); re-inviting revokes the old.
    uniqueIndex('org_invites_inviter_email_role_pending_uq')
      .on(t.inviterOrgId, t.email, t.inviteeRole)
      .where(sql`status = 'pending'`),
  ],
);

export type OrgInviteRow = typeof orgInvites.$inferSelect;
