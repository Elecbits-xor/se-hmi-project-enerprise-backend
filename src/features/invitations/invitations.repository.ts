import { and, desc, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { invitations, memberships, organizations, users } from '../../db/schema/index.js';
import type { Role } from '../../shared/constants/constants.js';

/**
 * Invitations data access — the only place the feature touches the DB, always
 * through the injected DbClient. Accept flows are transactional so a membership
 * and the invitation's accepted state are written together or not at all.
 */
export type InvitationRow = typeof invitations.$inferSelect;
export type OrgRow = typeof organizations.$inferSelect;
export type UserRow = typeof users.$inferSelect;

export const createInvitationsRepository = (db: DbClient) => {
  // Add a membership if the user isn't already in the org (idempotent).
  const ensureMembership = async (
    tx: DbClient,
    userId: string,
    orgId: string,
    role: Role,
  ): Promise<void> => {
    await tx.orm
      .insert(memberships)
      .values({ userId, orgId, role })
      .onConflictDoNothing({ target: [memberships.userId, memberships.orgId] });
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

    /** True if the email already has a membership in the org. */
    isMember: async (orgId: string, email: string): Promise<boolean> => {
      const rows = await db.orm
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .where(and(eq(memberships.orgId, orgId), eq(users.email, email)))
        .limit(1);
      return rows.length > 0;
    },

    listByOrg: async (orgId: string): Promise<InvitationRow[]> =>
      db.orm
        .select()
        .from(invitations)
        .where(eq(invitations.orgId, orgId))
        .orderBy(desc(invitations.createdAt)),

    findByTokenHash: async (tokenHash: string): Promise<InvitationRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash))
        .limit(1);
      return rows[0];
    },

    /** Revoke any pending invitation for (org, email) — used before re-inviting. */
    revokePending: async (orgId: string, email: string): Promise<void> => {
      await db.orm
        .update(invitations)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(
          and(
            eq(invitations.orgId, orgId),
            eq(invitations.email, email),
            eq(invitations.status, 'pending'),
          ),
        );
    },

    revokeById: async (orgId: string, id: string): Promise<InvitationRow | undefined> => {
      const rows = await db.orm
        .update(invitations)
        .set({ status: 'revoked', updatedAt: new Date() })
        .where(
          and(
            eq(invitations.id, id),
            eq(invitations.orgId, orgId),
            eq(invitations.status, 'pending'),
          ),
        )
        .returning();
      return rows[0];
    },

    insert: async (values: typeof invitations.$inferInsert): Promise<InvitationRow> => {
      const rows = await db.orm.insert(invitations).values(values).returning();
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

    /** Existing user accepts: create the membership and mark the invite accepted. */
    acceptExisting: async (input: {
      invitation: InvitationRow;
      userId: string;
    }): Promise<void> =>
      db.transaction(async (tx) => {
        await ensureMembership(
          tx,
          input.userId,
          input.invitation.orgId,
          input.invitation.role,
        );
        await markAccepted(tx, input.invitation.id);
      }),

    /** New user confirmed: verify email, create the membership, accept the invite. */
    confirmNewUser: async (input: {
      invitation: InvitationRow;
      userId: string;
    }): Promise<void> =>
      db.transaction(async (tx) => {
        await tx.orm
          .update(users)
          .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, input.userId));
        await ensureMembership(
          tx,
          input.userId,
          input.invitation.orgId,
          input.invitation.role,
        );
        await markAccepted(tx, input.invitation.id);
      }),
  };
};

export type InvitationsRepository = ReturnType<typeof createInvitationsRepository>;
