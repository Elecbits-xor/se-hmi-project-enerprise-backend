import { and, desc, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  invitations,
  membershipGroups,
  membershipPermissions,
  memberships,
  organizations,
  users,
} from '../../db/schema/index.js';
import type { PortalType, RoleName } from '../../shared/constants/constants.js';

/**
 * Invitations data access — the only place the feature touches the DB, always
 * through the injected DbClient. Accept flows are transactional so a membership
 * and the invitation's accepted state are written together or not at all.
 */
export type InvitationRow = typeof invitations.$inferSelect;
export type OrgRow = typeof organizations.$inferSelect;
export type UserRow = typeof users.$inferSelect;

/** The groups and inline permissions a new membership starts with, already resolved. */
export interface MembershipAccess {
  groupIds: string[];
  permissionIds: string[];
}

export const createInvitationsRepository = (db: DbClient) => {
  // Add a membership if the user isn't already on this face of the org (idempotent), and
  // grant it the invite's access. The face comes from the invitation's own portal_type (set at
  // create), so the invitee joins the face they were invited to regardless of which tree the
  // accept arrived on. The conflict target must name all three columns of the unique index, or
  // Postgres matches no constraint and rejects the statement.
  //
  // Access is written ONLY when this call created the membership. Someone who was already on
  // this face keeps the access an owner gave them; an old invite being accepted late must not
  // quietly widen or reset it.
  const ensureMembership = async (
    tx: DbClient,
    userId: string,
    invitation: InvitationRow,
    access: MembershipAccess,
  ): Promise<void> => {
    const [created] = await tx.orm
      .insert(memberships)
      .values({
        userId,
        orgId: invitation.orgId,
        portalType: invitation.portalType,
        role: invitation.role,
      })
      .onConflictDoNothing({
        target: [memberships.userId, memberships.orgId, memberships.portalType],
      })
      .returning({ id: memberships.id });
    if (!created) return;

    if (access.groupIds.length > 0) {
      await tx.orm
        .insert(membershipGroups)
        .values(
          access.groupIds.map((groupId) => ({ membershipId: created.id, groupId })),
        );
    }
    if (access.permissionIds.length > 0) {
      await tx.orm.insert(membershipPermissions).values(
        access.permissionIds.map((permissionId) => ({
          membershipId: created.id,
          permissionId,
        })),
      );
    }
  };

  const markAccepted = async (tx: DbClient, invitationId: string): Promise<void> => {
    await tx.orm
      .update(invitations)
      .set({ status: 'accepted', acceptedAt: new Date(), updatedAt: new Date() })
      .where(eq(invitations.id, invitationId));
  };

  return {
    findOrgById: async (orgId: string): Promise<OrgRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .limit(1);
      return rows[0];
    },

    findUserByEmail: async (email: string): Promise<UserRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      return rows[0];
    },

    /** True if the email already has a membership in the org ON THIS FACE. Portal-scoped so a
     *  customer member can still be invited to the vendor face (and vice versa). */
    isMember: async (
      orgId: string,
      email: string,
      portalType: PortalType,
    ): Promise<boolean> => {
      const rows = await db.orm
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .where(
          and(
            eq(memberships.orgId, orgId),
            eq(memberships.portalType, portalType),
            eq(users.email, email),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    /** The org's invitations ON THIS FACE — so a customer owner doesn't see vendor invites. */
    listByOrg: async (orgId: string, portalType: PortalType): Promise<InvitationRow[]> =>
      db.orm
        .select()
        .from(invitations)
        .where(and(eq(invitations.orgId, orgId), eq(invitations.portalType, portalType)))
        .orderBy(desc(invitations.createdAt)),

    findByTokenHash: async (tokenHash: string): Promise<InvitationRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash))
        .limit(1);
      return rows[0];
    },

    /**
     * Create an invitation, first revoking any outstanding pending invite for the same
     * (org, email, face) — re-inviting replaces, and only one pending is allowed per face
     * (partial-unique index). The revoke + insert run in one transaction; retried once on a
     * unique violation, so a double-submit (both revoke nothing, then race the insert) has
     * the loser revoke the now-committed row and insert cleanly instead of 500-ing.
     */
    insertReplacingPending: async (input: {
      orgId: string;
      email: string;
      role: RoleName;
      groupIds: string[];
      permissionIds: string[];
      portalType: PortalType;
      tokenHash: string;
      invitedByMembershipId: string;
      expiresAt: Date;
    }): Promise<InvitationRow> => {
      const run = (): Promise<InvitationRow> =>
        db.transaction(async (tx) => {
          await tx.orm
            .update(invitations)
            .set({ status: 'revoked', updatedAt: new Date() })
            .where(
              and(
                eq(invitations.orgId, input.orgId),
                eq(invitations.email, input.email),
                eq(invitations.portalType, input.portalType),
                eq(invitations.status, 'pending'),
              ),
            );
          const [row] = await tx.orm
            .insert(invitations)
            .values({
              orgId: input.orgId,
              email: input.email,
              role: input.role,
              groupIds: input.groupIds,
              permissionIds: input.permissionIds,
              portalType: input.portalType,
              tokenHash: input.tokenHash,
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

    /** Revoke a pending invitation by id, scoped to the caller's org AND face, so a customer
     *  owner can't revoke a vendor invite (or vice versa). */
    revokeById: async (
      orgId: string,
      id: string,
      portalType: PortalType,
    ): Promise<InvitationRow | undefined> => {
      const rows = await db.orm
        .update(invitations)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(
          and(
            eq(invitations.id, id),
            eq(invitations.orgId, orgId),
            eq(invitations.portalType, portalType),
            eq(invitations.status, 'pending'),
          ),
        )
        .returning();
      return rows[0];
    },

    /** Link (or refresh) an unconfirmed user row created during invited signup. */
    linkUnconfirmedUser: async (input: {
      email: string;
      cognitoSub: string;
      fullName?: string;
    }): Promise<UserRow> => {
      const rows = await db.orm
        .insert(users)
        .values({
          email: input.email,
          cognitoSub: input.cognitoSub,
          fullName: input.fullName,
        })
        .onConflictDoUpdate({
          target: users.email,
          set: { cognitoSub: input.cognitoSub, updatedAt: new Date() },
        })
        .returning();
      return rows[0];
    },

    /** Existing user accepts: create the membership (on the invite's face) with its access,
     *  and mark accepted. */
    acceptExisting: async (input: {
      invitation: InvitationRow;
      userId: string;
      access: MembershipAccess;
    }): Promise<void> =>
      db.transaction(async (tx) => {
        await ensureMembership(tx, input.userId, input.invitation, input.access);
        await markAccepted(tx, input.invitation.id);
      }),

    /** New user confirmed: verify email, create the membership (on the invite's face), accept. */
    confirmNewUser: async (input: {
      invitation: InvitationRow;
      userId: string;
      access: MembershipAccess;
    }): Promise<void> =>
      db.transaction(async (tx) => {
        await tx.orm
          .update(users)
          .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, input.userId));
        await ensureMembership(tx, input.userId, input.invitation, input.access);
        await markAccepted(tx, input.invitation.id);
      }),
  };
};

export type InvitationsRepository = ReturnType<typeof createInvitationsRepository>;
