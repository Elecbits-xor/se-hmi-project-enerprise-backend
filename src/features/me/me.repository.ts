import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/index.js';
import type { MembershipSummary } from './me.types.js';

/**
 * Data access for the `/me` endpoint — the user row and the orgs they belong to.
 * The only place these queries are built (functions + DI via the DbClient).
 */
export type UserRow = typeof users.$inferSelect;

export const createMeRepository = (db: DbClient) => ({
  findUserById: async (id: string): Promise<UserRow | undefined> => {
    const rows = await db.orm.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0];
  },

  /** All of the user's memberships, joined to their organization for name/slug. */
  findMemberships: async (userId: string): Promise<MembershipSummary[]> =>
    db.orm
      .select({
        orgId: memberships.orgId,
        role: memberships.role,
        orgName: organizations.name,
        orgSlug: organizations.slug,
      })
      .from(memberships)
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(eq(memberships.userId, userId)),
});

export type MeRepository = ReturnType<typeof createMeRepository>;
