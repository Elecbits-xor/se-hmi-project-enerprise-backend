import { NOTIFICATION_TYPES, PROJECT_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Request/response schemas for the notification inbox — the API side that READS what the
 * processor Lambda writes (docs/42). Every route is the caller's own inbox in one org on one
 * face, so no request carries a membership: it always comes from `req.membership`.
 */

// --- Requests ---------------------------------------------------------------

// A picked day, `YYYY-MM-DD`. Read as a whole day in India, like every other date a person picks.
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-26');

// The two orders the inbox can be read in, by when each notification arrived.
export const INBOX_SORTS = ['newest', 'oldest'] as const;
export type InboxSort = (typeof INBOX_SORTS)[number];

export const inboxListQuerySchema = z
  .object({
    // Query strings carry text, so the flag arrives as 'true'/'false' and is turned into a
    // boolean here; absent means every notification, read or not.
    unread: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
    // 100 lets the bell open on a full list in one request; the row is small, so a page that
    // size is still cheap.
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
    // Words in the title or body, case-insensitive: a PO number, a company, a reason.
    search: z.string().trim().min(1).max(100).optional(),
    // Only notifications from this day on, and up to the end of this day. Either end may be open.
    from: daySchema.optional(),
    to: daySchema.optional(),
    sort: z.enum(INBOX_SORTS).default('newest'),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '`from` must be on or before `to`',
    path: ['from'],
  });

export const markReadSchema = z
  .object({
    // Bounded so one request can't rewrite an unbounded set; the bell marks one at a time and
    // the page at most a screenful.
    ids: z.array(z.string().uuid()).min(1).max(100),
  })
  .strict()
  .openapi('MarkNotificationsRead');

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
      // What the notification points at, e.g. `po_pi_agreement`; with the ids below it is enough
      // for the client to build the link on its own portal (docs/42 "Linking").
      kind: z.string(),
      id: z.string(),
      projectId: z.string().optional(),
      // The project's kind — the customer portal's project routes differ per type. Absent on
      // notifications written before it was recorded; the client then falls back to a list.
      projectType: z.enum(PROJECT_TYPES).optional(),
    }),
    // Display tone — the client picks icon and colour from it.
    notificationType: z.enum(NOTIFICATION_TYPES),
    // Render `target` as a link only when true; otherwise show the notification as plain text.
    hasHyperlink: z.boolean(),
    read: z.boolean(),
    readAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('NotificationItem');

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

export const unreadCountSchema = z
  .object({ unreadCount: z.number().int() })
  .openapi('NotificationUnreadCount');

export const markReadResultSchema = z
  .object({
    // Rows actually changed — ids that were already read, or not the caller's, don't count.
    updated: z.number().int(),
    // The count after the change, so the badge updates without a second request.
    unreadCount: z.number().int(),
  })
  .openapi('MarkNotificationsReadResult');
