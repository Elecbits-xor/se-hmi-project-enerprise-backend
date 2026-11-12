import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { notifications, type NotificationRow } from '../../db/schema/index.js';
import type { InboxSort } from './notifications.inbox.schema.js';
import type { InboxOwner } from './notifications.types.js';

/** What one read of the inbox is narrowed to. Every field is optional except `unreadOnly`. */
export type InboxFilters = {
  unreadOnly: boolean;
  search?: string;
  // Instants, already resolved from the picked days by the service.
  from?: Date;
  to?: Date;
};

/**
 * Inbox data access for the API — reads and read-marks on `notifications`. Kept apart from the
 * Lambdas' `notifications.repository.ts` so the API's read paths never ship in a Lambda bundle.
 *
 * Every query is scoped by the caller's membership AND org: a membership belongs to exactly one
 * org, so the org filter is redundant today, but it keeps the tenant boundary explicit in the
 * SQL rather than resting on that invariant.
 */

const ownedBy = (owner: InboxOwner) =>
  and(
    eq(notifications.membershipId, owner.membershipId),
    eq(notifications.orgId, owner.orgId),
  );

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

const matching = (owner: InboxOwner, filters: InboxFilters) =>
  and(
    ownedBy(owner),
    filters.unreadOnly ? isNull(notifications.readAt) : undefined,
    filters.search
      ? or(
          ilike(notifications.title, likePattern(filters.search)),
          ilike(notifications.body, likePattern(filters.search)),
        )
      : undefined,
    filters.from ? gte(notifications.createdAt, filters.from) : undefined,
    filters.to ? lte(notifications.createdAt, filters.to) : undefined,
  );

export const createInboxRepository = (db: DbClient) => ({
  /** One page of the inbox, newest first unless asked for oldest. `id` keeps ties stable. */
  list: async (
    owner: InboxOwner,
    opts: InboxFilters & { sort: InboxSort; limit: number; offset: number },
  ): Promise<NotificationRow[]> => {
    const order = opts.sort === 'oldest' ? asc : desc;
    return db.orm
      .select()
      .from(notifications)
      .where(matching(owner, opts))
      .orderBy(order(notifications.createdAt), order(notifications.id))
      .limit(opts.limit)
      .offset(opts.offset);
  },

  /** How many rows the same filters match, for paging and the unread badge. */
  count: async (owner: InboxOwner, filters: InboxFilters): Promise<number> => {
    const [row] = await db.orm
      .select({ total: count() })
      .from(notifications)
      .where(matching(owner, filters));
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
