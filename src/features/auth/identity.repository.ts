import { and, asc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/index.js';
import { ORG_FACES, type PortalType } from '../../shared/constants/constants.js';

/**
 * Identity lookups used by the auth middleware to resolve a request's caller and
 * their membership. Read-only; the only place these queries are built.
 */
export type UserRow = typeof users.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;

/** A membership row plus the human's own name, which is what a document prints. */
export type MembershipWithUserName = MembershipRow & { userName: string | null };

export const createIdentityRepository = (db: DbClient) => ({
  /** Map a verified Cognito `sub` to our user row. */
  findUserByCognitoSub: async (cognitoSub: string): Promise<UserRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(users)
      .where(eq(users.cognitoSub, cognitoSub))
      .limit(1);
    return rows[0];
  },

  /**
   * The caller's membership in a specific org, on a specific portal. All three are
   * explicit because a user may hold two memberships in the *same* org with
   * different roles — without the portal, the role authorization reads would be
   * non-deterministic. No row means not a member of that org on that face.
   */
  findMembership: async (
    userId: string,
    orgId: string,
    portalType: PortalType,
  ): Promise<MembershipWithUserName | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(memberships),
        /*
         * The human's own name, joined here rather than derived downstream.
         *
         * Documents that record WHO acted — an NCR's issuer, a CAPA's owner, a GRN's receiver —
         * otherwise fall back to the email's local part, which prints a mail handle where a
         * person's name belongs. This is one join on a query every authenticated request already
         * runs, so resolving it here fixes that label for every feature at once.
         */
        userName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * The caller's PLATFORM membership, if any — the god-mode gate for cross-org platform
   * routes, which carry no `:orgId` to scope by. A platform user is XOR staff, so there's
   * at most one such row; no row means no platform access.
   */
  /**
   * The caller's membership in an org through EITHER of its faces — for the portal-neutral routes
   * that act for an org without caring which door the caller uses (asking the platform for a unit).
   *
   * A user may hold both faces in one org. Ordering by portal makes the pick deterministic — a pg
   * enum sorts in declaration order, which puts customer before vendor — so the same caller is
   * recorded as the same membership every time.
   * Platform memberships are excluded: staff act on the platform tree, not as an org member.
   */
  findOrgMembership: async (
    userId: string,
    orgId: string,
  ): Promise<MembershipWithUserName | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(memberships),
        // See `findMembership`: a document prints the human's name, not their email's prefix.
        userName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.orgId, orgId),
          inArray(memberships.portalType, [...ORG_FACES]),
        ),
      )
      .orderBy(asc(memberships.portalType))
      .limit(1);
    return rows[0];
  },

  /**
   * The caller's membership in an org that has the admin portal switched on — the seat that
   * makes them an admin at all. Used when an admin acts for an org they do not belong to: the
   * write is attributed to this seat, the way platform staff are attributed to theirs. Ordered by
   * org then face, so the same caller resolves to the same seat every time.
   */
  findAdminMembership: async (
    userId: string,
  ): Promise<MembershipWithUserName | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(memberships),
        userName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(organizations.adminPortalEnabled, true),
          inArray(memberships.portalType, [...ORG_FACES]),
        ),
      )
      .orderBy(asc(memberships.orgId), asc(memberships.portalType))
      .limit(1);
    return rows[0];
  },

  findPlatformMembership: async (
    userId: string,
  ): Promise<MembershipWithUserName | undefined> => {
    const rows = await db.orm
      .select({
        ...getTableColumns(memberships),
        // See `findMembership`: a document prints the human's name, not their email's prefix.
        userName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.userId, userId), eq(memberships.portalType, 'platform')))
      .limit(1);
    return rows[0];
  },

  /**
   * Does THIS org hold a platform-portal membership? The counterpart of `findPlatformMembership`
   * above: that resolves platform access FROM a caller's own membership; this validates an
   * ARBITRARY org id a caller named (a customer, addressing a `platform_customer` chat thread by
   * org id) before treating it as the platform side of anything. Index-backed by
   * `idx_memberships_org_portal`.
   */
  hasPlatformMembership: async (orgId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.portalType, 'platform')))
      .limit(1);
    return rows.length > 0;
  },
});

export type IdentityRepository = ReturnType<typeof createIdentityRepository>;
