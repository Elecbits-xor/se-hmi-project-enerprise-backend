import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { memberships, users } from '../../db/schema/index.js';

/**
 * Identity lookups used by the auth middleware to resolve a request's caller and
 * their membership. Read-only; the only place these queries are built.
 */
export type UserRow = typeof users.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;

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
   * The caller's membership in a specific organization. A user may belong to
   * several orgs, so the org is always explicit (it comes from the request's
   * route). No row means the caller is not a member of that org.
   */
  findMembership: async (
    userId: string,
    orgId: string,
  ): Promise<MembershipRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId)))
      .limit(1);
    return rows[0];
  },
});

export type IdentityRepository = ReturnType<typeof createIdentityRepository>;
