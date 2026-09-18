import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  membershipGroups,
  membershipPermissions,
  memberships,
  permissionGroups,
  users,
} from '../../db/schema/index.js';
import {
  FORMER_OWNER_ROLE,
  OWNER_ROLE,
  STANDARD_ACCESS_GROUP_KEY,
} from '../../shared/constants/constants.js';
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

/** The result of a role change / removal / transfer — the service maps it to an HTTP response. */
export type MemberMutationOutcome =
  | { ok: true }
  | { reason: 'not_found' | 'last_owner' | 'standard_access_missing' };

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
 * rows, so the owner guards can't be raced by two simultaneous changes.
 *
 * There is exactly one owner per org face (`memberships_one_owner_uq`), so the owner can never be
 * renamed or removed directly — ownership has to be transferred first.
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
      // The owner is always the only one, so renaming them would leave the org ownerless.
      // They stop being owner only when ownership is transferred to someone else.
      if (target.role === OWNER_ROLE && ownerCount <= 1) return { reason: 'last_owner' };
      await tx.orm
        .update(memberships)
        .set({ role, updatedAt: new Date() })
        .where(eq(memberships.id, membershipId));
      return { ok: true };
    }),

  /**
   * Transfer ownership to a member. Idempotent for the current owner.
   *
   * One owner per org face, so the current owner is demoted to `FORMER_OWNER_ROLE` (`admin`) in
   * the same transaction, BEFORE the target is promoted — the partial unique index is checked
   * per statement. It runs under the owner-row lock, so two concurrent transfers serialize.
   *
   * The former owner gets the portal's Standard Access group: they were never permission-
   * resolved, so they hold no stored access, and leaving them with none would lock them out
   * once enforcement is on. That is the same default any member with nothing picked gets.
   *
   * The new owner's stored groups and inline grants are cleared: an owner is not permission-
   * resolved, so those rows would sit dead until the day they are demoted — and then come alive
   * as access nobody remembers granting.
   */
  makeOwner: async (
    orgId: string,
    portalType: PortalType,
    membershipId: string,
  ): Promise<MemberMutationOutcome> =>
    db.transaction(async (tx) => {
      const { target, ownerIds } = await lockAndResolve(
        tx,
        orgId,
        portalType,
        membershipId,
      );
      if (!target) return { reason: 'not_found' };
      if (target.role === OWNER_ROLE) return { ok: true };

      const formerOwnerIds = ownerIds.filter((id) => id !== membershipId);
      if (formerOwnerIds.length > 0) {
        const [standardAccess] = await tx.orm
          .select({ id: permissionGroups.id })
          .from(permissionGroups)
          .where(
            and(
              eq(permissionGroups.key, STANDARD_ACCESS_GROUP_KEY),
              eq(permissionGroups.portalType, portalType),
              isNull(permissionGroups.orgId),
            ),
          )
          .limit(1);
        if (!standardAccess) return { reason: 'standard_access_missing' };

        for (const formerOwnerId of formerOwnerIds) {
          await tx.orm
            .update(memberships)
            .set({ role: FORMER_OWNER_ROLE, updatedAt: new Date() })
            .where(eq(memberships.id, formerOwnerId));
          await tx.orm
            .insert(membershipGroups)
            .values({ membershipId: formerOwnerId, groupId: standardAccess.id })
            .onConflictDoNothing();
        }
      }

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
      // The sole owner can't be removed; transfer ownership first.
      if (target.role === OWNER_ROLE && ownerCount <= 1) return { reason: 'last_owner' };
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
  ownerIds: string[];
  ownerCount: number;
}> => {
  const owners = await tx.orm
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.portalType, portalType),
        eq(memberships.role, OWNER_ROLE),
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
  return {
    target,
    ownerIds: owners.map((o) => o.id),
    ownerCount: owners.length,
  };
};

export type MembersRepository = ReturnType<typeof createMembersRepository>;
