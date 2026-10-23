import type { NotificationRow } from '../../db/schema/index.js';
import type { NotificationItem } from './notifications.types.js';

/** Pure row → response mapper for one inbox notification. */
export const toNotificationItem = (row: NotificationRow): NotificationItem => ({
  id: row.id,
  type: row.eventType,
  title: row.title,
  body: row.body,
  // jsonb comes back untyped; the processor only ever writes a NotificationTarget here.
  target: row.target as NotificationItem['target'],
  notificationType: row.notificationType,
  hasHyperlink: row.hasHyperlink,
  read: row.readAt !== null,
  readAt: row.readAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});
