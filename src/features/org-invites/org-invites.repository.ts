import { and, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  orgInvites,
  orgRelationships,
  users,
  type OrgInviteRow,
} from '../../db/schema/index.js';
import type {
  OrgInviteRole,
  OrgInviteStatus,
  PortalType,
  RelationshipStatus,
  RoleName,
} from '../../shared/constants/constants.js';

/**
 * Data access for partner invites (`org_invites`) — the only place these rows are written.
 *
 * The sender's queries are bounded by BOTH `inviter_org_id` and `invitee_role`: the org
 * scopes the tenant, and the role scopes the *face*, so a two-faced org's vendor-invites can
 * never be listed or revoked through its customer tree. The role is never a client field —
 * the controller derives it from the portal the request arrived through.
 *
 * The invitee's queries are bounded by their EMAIL instead, because that is the only handle
 * they are guaranteed to have: an invite may reach someone with no membership, no org, and
 * no portal.
 */

// A link in this state already connects the pair, so a fresh accept must not make a second
// one. 'removed' is the reopenable state. Written as a set rather than `=== 'active'` so that
// adding a lifecycle state forces this decision to be revisited instead of silently
// classifying the new state as dead.
const LIVE_RELATIONSHIP_STATUSES: readonly RelationshipStatus[] = ['active'];

// What the invitee (and the finalising owner) need to see: who is asking, and for what.
const inviteAudienceColumns = {
  id: orgInvites.id,
  inviterOrgId: organizations.id,
  inviterOrgName: organizations.name,
  inviterOrgSlug: organizations.slug,
  invitedByName: users.fullName,
  inviteeRole: orgInvites.inviteeRole,
  services: orgInvites.services,
  status: orgInvites.status,
  selectedOrgId: orgInvites.selectedOrgId,
  createdAt: orgInvites.createdAt,
  expiresAt: orgInvites.expiresAt,
};

export type InviteAudienceRow = {
  id: string;
  inviterOrgId: string;
  inviterOrgName: string;
  inviterOrgSlug: string;
  invitedByName: string | null;
  inviteeRole: OrgInviteRole;
  services: string[];
  status: OrgInviteStatus;
  selectedOrgId: string | null;
  createdAt: Date;
  expiresAt: Date;
};

// One face the caller holds on one org — the raw material for the inbox's `eligibleOrgs`.
export type UserOrgRow = {
  orgId: string;
  name: string;
  slug: string;
  portalType: PortalType;
  role: RoleName;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the other list queries use. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export const createOrgInvitesRepository = (db: DbClient) => ({
  /**
   * Create a pending invite, revoking any outstanding one for the same (inviter, email, role)
   * first — the partial-unique index allows only one pending, and re-inviting should replace,
   * not collide. Runs in a transaction so the revoke + insert are atomic.
   *
   * The revoke covers 'org_selected' as well as 'pending', not because the index requires it
   * (it only indexes 'pending') but because that invite is still live: a member had routed it
   * to their org and it was sitting in that org's owner queue. Re-inviting replaces the ask,
   * so leaving the old one would put two competing invites for the same pair in front of two
   * different people. Statuses past that ('accepted', 'rejected', 'revoked') are settled and
   * left alone.
   *
   * An already-'accepted' invite is deliberately NOT a reason to refuse: we never resolved
   * which org the invitee would pick, and the same person may well be connecting a second org
   * they own. The "already connected" check belongs at accept, where the org is finally known.
   *
   * Retries once on a unique violation: two near-simultaneous invites for the same email can
   * both pass the revoke (neither's insert committed yet) and race the insert; the loser's
   * retry revokes the now-committed pending row, then inserts cleanly. A double-click is the
   * common trigger.
   */
  createInvite: async (input: {
    inviterOrgId: string;
    inviteeRole: OrgInviteRole;
    email: string;
    services: string[];
    invitedByMembershipId: string;
    expiresAt: Date;
  }): Promise<OrgInviteRow> => {
    const run = (): Promise<OrgInviteRow> =>
      db.transaction(async (tx) => {
        await tx.orm
          .update(orgInvites)
          .set({ status: 'revoked', updatedAt: new Date() })
          .where(
            and(
              eq(orgInvites.inviterOrgId, input.inviterOrgId),
              eq(orgInvites.email, input.email),
              eq(orgInvites.inviteeRole, input.inviteeRole),
              inArray(orgInvites.status, ['pending', 'org_selected']),
            ),
          );
        const [row] = await tx.orm
          .insert(orgInvites)
          .values({
            inviterOrgId: input.inviterOrgId,
            inviteeRole: input.inviteeRole,
            email: input.email,
            services: input.services,
            invitedByMembershipId: input.invitedByMembershipId,
            expiresAt: input.expiresAt,
          })
          .returning();
        return row;
      });
    try {
      return await run();
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return await run();
      throw err;
    }
  },

  /**
   * A page of the org's sent invites for one face, plus the total matching the filter.
   * `search` matches the invitee email (case-insensitive); `status` narrows to one lifecycle
   * state. Newest-sent first (id as the unique tiebreaker so offset paging can't skip or
   * duplicate rows when two invites share a created_at).
   */
  listSentInvites: async (opts: {
    inviterOrgId: string;
    inviteeRole: OrgInviteRole;
    search?: string;
    status?: OrgInviteStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: OrgInviteRow[]; total: number }> => {
    const scope = and(
      eq(orgInvites.inviterOrgId, opts.inviterOrgId),
      eq(orgInvites.inviteeRole, opts.inviteeRole),
      opts.status ? eq(orgInvites.status, opts.status) : undefined,
      opts.search ? ilike(orgInvites.email, likePattern(opts.search)) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(orgInvites)
        .where(scope)
        .orderBy(desc(orgInvites.createdAt), desc(orgInvites.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgInvites)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * Revoke a pending invite the org owns. Race-safe: reads + locks the row, and only a
   * still-pending invite can be revoked (an already accepted/revoked one is reported back
   * rather than silently overwritten). Scoped by inviter org AND face, so a caller can only
   * revoke invites its own tree sent.
   */
  revokeInvite: async (
    inviterOrgId: string,
    inviteeRole: OrgInviteRole,
    id: string,
  ): Promise<RevokeInviteOutcome> =>
    db.transaction(async (tx) => {
      const [row] = await tx.orm
        .select({ status: orgInvites.status })
        .from(orgInvites)
        .where(
          and(
            eq(orgInvites.id, id),
            eq(orgInvites.inviterOrgId, inviterOrgId),
            eq(orgInvites.inviteeRole, inviteeRole),
          ),
        )
        .limit(1)
        .for('update');
      if (!row) return { reason: 'not_found' };
      if (row.status !== 'pending') return { reason: 'not_pending' };
      const [updated] = await tx.orm
        .update(orgInvites)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(eq(orgInvites.id, id))
        .returning();
      return { ok: true, invite: updated };
    }),

  /** One invite by id, unscoped — who may act on it differs per route (the invitee matches
   *  on email, the owner on selected_org_id), so the service does that check. */
  findInviteById: async (id: string): Promise<OrgInviteRow | undefined> => {
    const [row] = await db.orm
      .select()
      .from(orgInvites)
      .where(eq(orgInvites.id, id))
      .limit(1);
    return row;
  },

  /**
   * A page of the invitee's inbox, found by EMAIL — the one identifier that survives having
   * no membership, no org and no portal. Includes 'org_selected' so a member who already
   * routed an invite can see it sitting with their owners. Expired invites are returned too
   * (the service flags them) rather than vanishing, so the UI can say "expired" instead of
   * silently dropping one the sender can see.
   */
  listInboxForEmail: async (opts: {
    email: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: InviteAudienceRow[]; total: number }> => {
    const scope = and(
      eq(orgInvites.email, opts.email),
      inArray(orgInvites.status, ['pending', 'org_selected']),
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(inviteAudienceColumns)
        .from(orgInvites)
        .innerJoin(organizations, eq(orgInvites.inviterOrgId, organizations.id))
        .leftJoin(memberships, eq(orgInvites.invitedByMembershipId, memberships.id))
        .leftJoin(users, eq(memberships.userId, users.id))
        .where(scope)
        .orderBy(desc(orgInvites.createdAt), desc(orgInvites.id))
        .limit(opts.limit)
        .offset(opts.offset),
      // Counted off org_invites alone: the joins above only decorate a row (inviter org,
      // sender name) and can't change how many there are, so the count needn't pay for them.
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgInvites)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * A page of the invites a member routed to this org that its owners must now finalize.
   * Scoped by the chosen org AND the face it was invited as, so an org invited as a vendor
   * queues on the vendor tree only.
   */
  listIncoming: async (opts: {
    selectedOrgId: string;
    inviteeRole: OrgInviteRole;
    limit: number;
    offset: number;
  }): Promise<{ rows: InviteAudienceRow[]; total: number }> => {
    const scope = and(
      eq(orgInvites.selectedOrgId, opts.selectedOrgId),
      eq(orgInvites.inviteeRole, opts.inviteeRole),
      eq(orgInvites.status, 'org_selected'),
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select(inviteAudienceColumns)
        .from(orgInvites)
        .innerJoin(organizations, eq(orgInvites.inviterOrgId, organizations.id))
        .leftJoin(memberships, eq(orgInvites.invitedByMembershipId, memberships.id))
        .leftJoin(users, eq(memberships.userId, users.id))
        .where(scope)
        .orderBy(desc(orgInvites.createdAt), desc(orgInvites.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgInvites)
        .where(scope),
    ]);
    return { rows, total };
  },

  /**
   * The caller's orgs, one row per face they hold. Powers the inbox's `eligibleOrgs`: the
   * service keeps the rows whose portal matches each invite's `invitee_role`. Read once per
   * request rather than once per invite.
   */
  listUserOrgs: async (userId: string): Promise<UserOrgRow[]> =>
    db.orm
      .select({
        orgId: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        portalType: memberships.portalType,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(eq(memberships.userId, userId)),

  /** The caller's membership on one org's given face, or undefined — proves they may accept
   *  through that org, and its role decides whether they can finalize or only forward. */
  findMembership: async (
    userId: string,
    orgId: string,
    portalType: PortalType,
  ): Promise<{ id: string; role: RoleName } | undefined> => {
    const [row] = await db.orm
      .select({ id: memberships.id, role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
        ),
      )
      .limit(1);
    return row;
  },

  /**
   * A member routes the invite to one of their orgs without forming the link: 'pending' ->
   * 'org_selected'. Guarded on 'pending' in the WHERE, so two members racing to pick
   * different orgs can't both win — the loser matches no row and is told the invite moved on.
   */
  selectOrgForInvite: async (
    inviteId: string,
    selectedOrgId: string,
  ): Promise<OrgInviteRow | undefined> => {
    const [row] = await db.orm
      .update(orgInvites)
      .set({ status: 'org_selected', selectedOrgId, updatedAt: new Date() })
      .where(and(eq(orgInvites.id, inviteId), eq(orgInvites.status, 'pending')))
      .returning();
    return row;
  },

  /**
   * The hand-off: close the invite and create the link it produced, atomically.
   *
   * This is the one place `org_relationships` rows are born, and it deliberately writes
   * another feature's table — splitting it across two repositories to respect the module
   * boundary would cost the transaction, which is the only thing keeping the pair consistent.
   *
   * Direction comes from `invitee_role`: the invited side is the customer or the vendor, and
   * the inviter is the other. A previously 'removed'/'rejected' link between the same pair is
   * reopened rather than duplicated (the (customer, vendor) unique index forbids a second).
   * The invite update is guarded on it still being actionable, so a double-accept yields one
   * link, not two — the loser's whole transaction rolls back, link included.
   *
   * The `FOR UPDATE` above locks an existing link, but locks nothing when there is none — so
   * two DIFFERENT invites between the same pair (one org invited two people there) can both
   * find no row and both insert. The unique index catches that; 23505 is translated to the
   * same 'already_linked' the sequential path returns, so a race and a retry look alike.
   */
  acceptInvite: async (input: {
    inviteId: string;
    selectedOrgId: string;
    acceptedByMembershipId: string;
    inviterOrgId: string;
    inviteeRole: OrgInviteRole;
    services: string[];
  }): Promise<AcceptInviteOutcome> => {
    try {
      return await runAccept(db, input);
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        return { reason: 'already_linked' };
      throw err;
    }
  },

  /**
   * Decline an invite: -> 'rejected'. `from` bounds which statuses may be declined, so the
   * invitee's reject (pending only) and the owner's decline (org_selected only) share one
   * query without either being able to act on the other's stage.
   */
  rejectInvite: async (
    inviteId: string,
    from: OrgInviteStatus[],
  ): Promise<OrgInviteRow | undefined> => {
    const [row] = await db.orm
      .update(orgInvites)
      .set({ status: 'rejected', updatedAt: new Date() })
      .where(and(eq(orgInvites.id, inviteId), inArray(orgInvites.status, from)))
      .returning();
    return row;
  },

  /** The inviter org's name, for the notification email. */
  findOrgName: async (orgId: string): Promise<string | undefined> => {
    const [row] = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return row?.name;
  },
});

/** The accept transaction itself, lifted out so the 23505 translation above can wrap it —
 *  Postgres aborts the whole transaction on a unique violation, so it can't be caught inside. */
const runAccept = (
  db: DbClient,
  input: {
    inviteId: string;
    selectedOrgId: string;
    acceptedByMembershipId: string;
    inviterOrgId: string;
    inviteeRole: OrgInviteRole;
    services: string[];
  },
): Promise<AcceptInviteOutcome> =>
  db.transaction(async (tx) => {
    const customerOrgId =
      input.inviteeRole === 'customer' ? input.selectedOrgId : input.inviterOrgId;
    const vendorOrgId =
      input.inviteeRole === 'vendor' ? input.selectedOrgId : input.inviterOrgId;

    const [existing] = await tx.orm
      .select({ id: orgRelationships.id, status: orgRelationships.status })
      .from(orgRelationships)
      .where(
        and(
          eq(orgRelationships.customerOrgId, customerOrgId),
          eq(orgRelationships.vendorOrgId, vendorOrgId),
        ),
      )
      .limit(1)
      .for('update');

    if (existing && LIVE_RELATIONSHIP_STATUSES.includes(existing.status)) {
      return { reason: 'already_linked' };
    }

    let relationshipId: string;
    if (existing) {
      // 'removed' -> reopen the same row, carrying this invite's services. Reopening beats
      // inserting: the (customer, vendor) pair is unique, and the history stays attached.
      const [reopened] = await tx.orm
        .update(orgRelationships)
        .set({
          status: 'active',
          services: input.services,
          updatedAt: new Date(),
        })
        .where(eq(orgRelationships.id, existing.id))
        .returning({ id: orgRelationships.id });
      relationshipId = reopened.id;
    } else {
      const [created] = await tx.orm
        .insert(orgRelationships)
        .values({
          customerOrgId,
          vendorOrgId,
          // Explicit rather than relying on the column default: both companies have now
          // agreed — the inviter by sending, the invitee's owner by accepting — so there is
          // nobody left to wait for and the link is live immediately.
          status: 'active',
          services: input.services,
        })
        .returning({ id: orgRelationships.id });
      relationshipId = created.id;
    }

    const [closed] = await tx.orm
      .update(orgInvites)
      .set({
        status: 'accepted',
        selectedOrgId: input.selectedOrgId,
        acceptedByMembershipId: input.acceptedByMembershipId,
        orgRelationshipId: relationshipId,
        acceptedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orgInvites.id, input.inviteId),
          inArray(orgInvites.status, ['pending', 'org_selected']),
        ),
      )
      .returning();
    // A concurrent accept closed it first — throw so the link above rolls back with us.
    if (!closed) {
      throw createError(409, 'This invite has already been acted on', {
        code: 'INVITE_NOT_ACTIONABLE',
      });
    }

    return { ok: true, relationshipId, invite: closed };
  });

// The revoked invite on success, or why it was refused (so the service picks the status).
export type RevokeInviteOutcome =
  | { ok: true; invite: OrgInviteRow }
  | { reason: 'not_found' | 'not_pending' };

// The new/reopened link on success, or the one refusal the caller can act on: the two orgs
// are already connected in this direction.
export type AcceptInviteOutcome =
  | { ok: true; relationshipId: string; invite: OrgInviteRow }
  | { reason: 'already_linked' };

export type OrgInvitesRepository = ReturnType<typeof createOrgInvitesRepository>;
