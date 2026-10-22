import { toNotificationItem } from './notifications.inbox.dto.js';
import type { InboxOwner, InboxRepository } from './notifications.inbox.repository.js';
import type {
  InboxListQuery,
  MarkReadResult,
  NotificationList,
  UnreadCount,
} from './notifications.inbox.schema.js';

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
    const opts = { unreadOnly: query.unread, limit: query.limit, offset: query.offset };
    const [rows, total] = await Promise.all([
      repo.list(owner, opts),
      repo.count(owner, query.unread),
    ]);
    return {
      items: rows.map(toNotificationItem),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  const unreadCount = async (owner: InboxOwner): Promise<UnreadCount> => ({
    unreadCount: await repo.count(owner, true),
  });

  const markRead = async (owner: InboxOwner, ids: string[]): Promise<MarkReadResult> => {
    const updated = await repo.markRead(owner, ids);
    return { updated, unreadCount: await repo.count(owner, true) };
  };

  const markAllRead = async (owner: InboxOwner): Promise<MarkReadResult> => {
    const updated = await repo.markAllRead(owner);
    return { updated, unreadCount: await repo.count(owner, true) };
  };

  return { list, unreadCount, markRead, markAllRead };
};

export type InboxService = ReturnType<typeof createInboxService>;
