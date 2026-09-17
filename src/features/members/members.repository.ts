import { and, asc, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  membershipGroups,
  membershipPermissions,
  memberships,
  users,
} from '../../db/schema/index.js';
import { OWNER_ROLE } from '../../shared/constants/constants.js';
import type { PortalType, RoleName } from '../../shared/constants/constants.js';

/** A membership row joined to its user — the roster row shape. `userIsActive` is the shared
 *  ACCOUNT status (users.is_active): a deactivated person reads inactive in every org they're in,
 *  whereas removing them from an org deletes the membership row entirely. */
export interface MemberRow {
  membershipId: string;
  role: RoleName;
  portalType: PortalType;
  createdAt: Date;
  userId: string;
  userName: string | null;
  userEmail: string;
  userIsActive: boolean;
}

/** The result of a role change / removal — the service maps it to an HTTP response. */
export type MemberMutationOutcome = { ok: true } | { reason: 'not_found' | 'last_owner' };

const memberFields = {
  membershipId: memberships.id,
  role: memberships.role,
  portalType: memberships.portalType,
  createdAt: memberships.createdAt,
  userId: users.id,
  userName: users.fullName,
  userEmail: users.email,
  userIsActive: users.isActive,
};

/**
 * Members data access. Reads/writes are scoped by org AND portal: a membership is one face of
 * an org, so the customer owner only ever sees/touches the org's CUSTOMER-side members, not
 * its vendor face. Role changes and removals run in a transaction that LOCKS the org's owner
 * rows, so the last-owner guard can't be raced by two simultaneous demotions.
 */
export const createMembersRepository = (db: DbClient) => ({
  listByOrg: async (orgId: string, portalType: PortalType): Promise<MemberRow[]> =>
    db.orm
      .select(memberFields)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, orgId), eq(memberships.portalType, portalType)))
      .orderBy(asc(memberships.createdAt)),

  /** One member (org + portal scoped) — used to return the updated roster row. */
  findMember: async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<MemberRow | undefined> => {
    const rows = await db.orm
      .select(memberFields)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.id, membershipId),
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
        ),
      )
      .limit(1);
    return rows[0];
  },

  changeRole: async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
    role: RoleName,
  ): Promise<MemberMutationOutcome> =>
    db.transaction(async (tx) => {
      const { target, ownerCount } = await lockAndResolve(
        tx,
        orgId,
        portalType,
        membershipId,
      );
      if (!target) return { reason: 'not_found' };
      // Demoting the sole owner would leave the org ownerless.
      if (target.role === 'owner' && role !== 'owner' && ownerCount === 1) {
        return { reason: 'last_owner' };
      }
      await tx.orm
        .update(memberships)
        .set({ role, updatedAt: new Date() })
        .where(eq(memberships.id, membershipId));
      return { ok: true };
    }),

  /**
   * Make a member an owner. Idempotent for someone who already is one.
   *
   * Runs under the same owner-row lock as a demotion, so a promotion and a concurrent demotion
   * of the last other owner serialize instead of both reading a stale owner count.
   *
   * Their stored groups and inline grants are cleared in the same transaction: an owner is not
   * permission-resolved, so those rows would sit dead until the day they are demoted — and then
   * come alive as access nobody remembers granting. A demoted owner starts from nothing, and an
   * owner hands them access deliberately.
   */
  makeOwner: async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<MemberMutationOutcome> =>
    db.transaction(async (tx) => {
      const { target } = await lockAndResolve(tx, orgId, portalType, membershipId);
      if (!target) return { reason: 'not_found' };
      if (target.role === OWNER_ROLE) return { ok: true };
      await tx.orm
        .update(memberships)
        .set({ role: OWNER_ROLE, updatedAt: new Date() })
        .where(eq(memberships.id, membershipId));
      await tx.orm
        .delete(membershipGroups)
        .where(eq(membershipGroups.membershipId, membershipId));
      await tx.orm
        .delete(membershipPermissions)
        .where(eq(membershipPermissions.membershipId, membershipId));
      return { ok: true };
    }),

  remove: async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<MemberMutationOutcome> =>
    db.transaction(async (tx) => {
      const { target, ownerCount } = await lockAndResolve(
        tx,
        orgId,
        portalType,
        membershipId,
      );
      if (!target) return { reason: 'not_found' };
      if (target.role === 'owner' && ownerCount === 1) return { reason: 'last_owner' };
      await tx.orm.delete(memberships).where(eq(memberships.id, membershipId));
      return { ok: true };
    }),
});

/** Lock the org's owner rows (serializes concurrent owner changes) and resolve the target. */
const lockAndResolve = async (
  tx: DbClient,
  orgId: string,
  portalType: PortalType,
  membershipId: string,
): Promise<{
  target: { id: string; role: RoleName } | undefined;
  ownerCount: number;
}> => {
  const owners = await tx.orm
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.portalType, portalType),
        eq(memberships.role, 'owner'),
      ),
    )
    .for('update');
  const [target] = await tx.orm
    .select({ id: memberships.id, role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.id, membershipId),
        eq(memberships.orgId, orgId),
        eq(memberships.portalType, portalType),
      ),
    )
    .limit(1);
  return { target, ownerCount: owners.length };
};

export type MembersRepository = ReturnType<typeof createMembersRepository>;
