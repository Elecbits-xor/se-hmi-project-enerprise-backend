import { z } from '../../shared/zod.js';

/**
 * Request/response schemas for the notification inbox — the API side that READS what the
 * processor Lambda writes (docs/42). Every route is the caller's own inbox in one org on one
 * face, so no request carries a membership: it always comes from `req.membership`.
 */

// --- Requests ---------------------------------------------------------------

export const inboxListQuerySchema = z
  .object({
    // Query strings carry text, so the flag arrives as 'true'/'false' and is turned into a
    // boolean here; absent means every notification, read or not.
    unread: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type InboxListQuery = z.infer<typeof inboxListQuerySchema>;

export const markReadSchema = z
  .object({
    // Bounded so one request can't rewrite an unbounded set; the bell marks one at a time and
    // the page at most a screenful.
    ids: z.array(z.string().uuid()).min(1).max(100),
  })
  .strict()
  .openapi('MarkNotificationsRead');
export type MarkReadInput = z.infer<typeof markReadSchema>;

// --- Responses --------------------------------------------------------------

export const notificationItemSchema = z
  .object({
    id: z.string().uuid(),
    // The event that produced it, e.g. `pi.rejected` — lets the client pick an icon.
    type: z.string(),
    title: z.string(),
    body: z.string(),
    // A semantic pointer, not a URL: the client maps `kind` to the route on its own portal.
    target: z.object({
      kind: z.string(),
      id: z.string(),
      projectId: z.string().optional(),
    }),
    read: z.boolean(),
    readAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('NotificationItem');
export type NotificationItem = z.infer<typeof notificationItemSchema>;

export const notificationListSchema = z
  .object({
    items: z.array(notificationItemSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('NotificationList');
export type NotificationList = z.infer<typeof notificationListSchema>;

export const unreadCountSchema = z
  .object({ unreadCount: z.number().int() })
  .openapi('NotificationUnreadCount');
export type UnreadCount = z.infer<typeof unreadCountSchema>;

export const markReadResultSchema = z
  .object({
    // Rows actually changed — ids that were already read, or not the caller's, don't count.
    updated: z.number().int(),
    // The count after the change, so the badge updates without a second request.
    unreadCount: z.number().int(),
  })
  .openapi('MarkNotificationsReadResult');
export type MarkReadResult = z.infer<typeof markReadResultSchema>;
