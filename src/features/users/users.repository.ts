import { and, asc, desc, eq, exists, ilike, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/index.js';

export type UserRow = typeof users.$inferSelect;

/** A membership row with the org it belongs to — what the user list nests per user. */
export type UserMembershipRow = {
  id: string;
  userId: string;
  portalType: (typeof memberships.$inferSelect)['portalType'];
  role: string;
  createdAt: Date;
  orgId: string;
  orgName: string;
  orgSlug: string;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally, not as wildcards
 *  (`\` is Postgres's default ILIKE escape char). Same helper the projects list uses. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * Read side of the platform user directory. Cross-tenant by design — the route gates it
 * behind `loadPlatformMembership`, so nothing here is scoped by org.
 */
export const createUsersRepository = (db: DbClient) => ({
  /**
   * A page of users plus the total matching the filter. A non-empty `search` matches email,
   * full name, or the name of any org the user is a member of; applied to both the page and
   * the count so `total` reflects the filter.
   */
  list: async (opts: {
    search?: string;
    sort: 'asc' | 'desc';
    limit: number;
    offset: number;
  }): Promise<{ rows: UserRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;
    const pattern = opts.search ? likePattern(opts.search) : undefined;
    const scope = pattern
      ? or(
          ilike(users.email, pattern),
          ilike(users.fullName, pattern),
          // EXISTS, not a join: a join would repeat the user once per matching membership
          // and break both the page size and the count.
          exists(
            db.orm
              .select({ one: sql`1` })
              .from(memberships)
              .innerJoin(organizations, eq(organizations.id, memberships.orgId))
              .where(
                and(eq(memberships.userId, users.id), ilike(organizations.name, pattern)),
              ),
          ),
        )
      : undefined;
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(users)
        .where(scope)
        // id is the unique tiebreaker: created_at can tie, and with offset paging a
        // non-unique sort key can skip or duplicate rows across pages.
        .orderBy(dir(users.createdAt), dir(users.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(users)
        .where(scope),
    ]);
    return { rows, total };
  },

  /** Every membership of the given users, with its org — one query for the whole page. */
  listMemberships: async (userIds: string[]): Promise<UserMembershipRow[]> => {
    if (userIds.length === 0) return [];
    return db.orm
      .select({
        id: memberships.id,
        userId: memberships.userId,
        portalType: memberships.portalType,
        role: memberships.role,
        createdAt: memberships.createdAt,
        orgId: organizations.id,
        orgName: organizations.name,
        orgSlug: organizations.slug,
      })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.orgId))
      .where(inArray(memberships.userId, userIds))
      .orderBy(asc(memberships.createdAt), asc(memberships.id));
  },
});

export type UsersRepository = ReturnType<typeof createUsersRepository>;
