import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { notifications, type NotificationRow } from '../../db/schema/index.js';

/**
 * Inbox data access for the API — reads and read-marks on `notifications`. Kept apart from the
 * Lambdas' `notifications.repository.ts` so the API's read paths never ship in a Lambda bundle.
 *
 * Every query is scoped by the caller's membership AND org: a membership belongs to exactly one
 * org, so the org filter is redundant today, but it keeps the tenant boundary explicit in the
 * SQL rather than resting on that invariant.
 */

/** The caller's inbox: one membership in one org. */
export interface InboxOwner {
  membershipId: string;
  orgId: string;
}

const ownedBy = (owner: InboxOwner) =>
  and(
    eq(notifications.membershipId, owner.membershipId),
    eq(notifications.orgId, owner.orgId),
  );

const unreadFilter = (owner: InboxOwner, unreadOnly: boolean) =>
  unreadOnly ? and(ownedBy(owner), isNull(notifications.readAt)) : ownedBy(owner);

export const createInboxRepository = (db: DbClient) => ({
  /** One page of the inbox, newest first. */
  list: async (
    owner: InboxOwner,
    opts: { unreadOnly: boolean; limit: number; offset: number },
  ): Promise<NotificationRow[]> =>
    db.orm
      .select()
      .from(notifications)
      .where(unreadFilter(owner, opts.unreadOnly))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(opts.limit)
      .offset(opts.offset),

  /** How many rows the same filter matches, for paging. */
  count: async (owner: InboxOwner, unreadOnly: boolean): Promise<number> => {
    const [row] = await db.orm
      .select({ total: count() })
      .from(notifications)
      .where(unreadFilter(owner, unreadOnly));
    return row?.total ?? 0;
  },

  /** Mark these of the caller's notifications read; ids that aren't theirs, or are already
   *  read, are left alone. Returns how many changed. */
  markRead: async (owner: InboxOwner, ids: string[]): Promise<number> => {
    const rows = await db.orm
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(
        and(ownedBy(owner), inArray(notifications.id, ids), isNull(notifications.readAt)),
      )
      .returning({ id: notifications.id });
    return rows.length;
  },

  /** Mark every unread notification of the caller's read. Returns how many changed. */
  markAllRead: async (owner: InboxOwner): Promise<number> => {
    const rows = await db.orm
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(ownedBy(owner), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return rows.length;
  },
});

export type InboxRepository = ReturnType<typeof createInboxRepository>;
