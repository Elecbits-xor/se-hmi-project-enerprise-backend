import { toNotificationItem } from './notifications.inbox.dto.js';
import type { InboxRepository } from './notifications.inbox.repository.js';
import type {
  InboxListQuery,
  InboxOwner,
  MarkReadResult,
  NotificationList,
  UnreadCount,
} from './notifications.types.js';

/**
 * The notification inbox — the caller's own notifications in one org. There are no rules here
 * beyond ownership, which the repository enforces on every query: reading or marking another
 * member's notification is impossible rather than refused, so a foreign id simply changes
 * nothing.
 */
export const createInboxService = (deps: { repo: InboxRepository }) => {
  const { repo } = deps;

  const list = async (
    owner: InboxOwner,
    query: InboxListQuery,
  ): Promise<NotificationList> => {
    // A picked day is the whole of that day in India: from its first millisecond to its last.
    const filters = {
      unreadOnly: query.unread,
      search: query.search,
      from: query.from ? new Date(`${query.from}T00:00:00.000+05:30`) : undefined,
      to: query.to ? new Date(`${query.to}T23:59:59.999+05:30`) : undefined,
    };
    const [rows, total] = await Promise.all([
      repo.list(owner, {
        ...filters,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset,
      }),
      repo.count(owner, filters),
    ]);
    return {
      items: rows.map(toNotificationItem),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  const unreadCount = async (owner: InboxOwner): Promise<UnreadCount> => ({
    unreadCount: await repo.count(owner, { unreadOnly: true }),
  });

  const markRead = async (owner: InboxOwner, ids: string[]): Promise<MarkReadResult> => {
    const updated = await repo.markRead(owner, ids);
    return { updated, unreadCount: await repo.count(owner, { unreadOnly: true }) };
  };

  const markAllRead = async (owner: InboxOwner): Promise<MarkReadResult> => {
    const updated = await repo.markAllRead(owner);
    return { updated, unreadCount: await repo.count(owner, { unreadOnly: true }) };
  };

  return { list, unreadCount, markRead, markAllRead };
};

export type InboxService = ReturnType<typeof createInboxService>;
