import { z } from '../../shared/zod.js';
import {
  INBOX_PORTALS,
  NOTIFICATION_CATEGORIES,
  RECIPIENT_STRATEGIES,
} from './notifications.constants.js';

/**
 * Request and response schemas for the platform's recipient policies (docs/45): which recipient
 * strategies each notification uses, per channel. The strategies themselves are code; the platform
 * only chooses among those an event supports. No portal split — strategies are already relative
 * to whoever acted.
 */

const strategySchema = z.enum(RECIPIENT_STRATEGIES);

const strategyListSchema = z
  .array(strategySchema)
  .min(1)
  .max(RECIPIENT_STRATEGIES.length)
  .refine((list) => new Set(list).size === list.length, {
    message: 'Name each strategy once',
  });

const channelStrategiesSchema = z.object({
  inApp: z.array(strategySchema),
  email: z.array(strategySchema),
});

// --- PATCH -------------------------------------------------------------------------

const policyChangeSchema = z
  .object({
    eventType: z.string().min(1).max(100),
    // A list replaces the channel's strategies; null puts it back on the default; omitted keeps
    // whatever it has now. An empty list is refused: switching a notification off is a setting.
    inApp: strategyListSchema.nullable().optional(),
    email: strategyListSchema.nullable().optional(),
  })
  .strict()
  .refine((change) => change.inApp !== undefined || change.email !== undefined, {
    message: 'Send inApp, email or both',
  });

export const updateRecipientPoliciesSchema = z
  .object({ policies: z.array(policyChangeSchema).min(1).max(100) })
  .strict()
  .refine(
    (body) =>
      new Set(body.policies.map((p) => p.eventType)).size === body.policies.length,
    { message: 'Name each notification once' },
  )
  .openapi('UpdateNotificationRecipientPolicies');

// --- GET ---------------------------------------------------------------------------

const policyEventSchema = z.object({
  eventType: z.string(),
  label: z.string(),
  description: z.string(),
  // The portal(s) whose inbox this notification lands in, for grouping the screen. Display only:
  // the stored strategies stay relative to whoever acted, so the policy row has no portal.
  recipientPortals: z.array(z.enum(INBOX_PORTALS)),
  // The strategies this notification can use; the PATCH refuses any other.
  supported: z.array(strategySchema),
  default: channelStrategiesSchema,
  // What the platform stored, as stored; null = the default. A name the code no longer offers for
  // this event is ignored by `effective`.
  selected: z.object({
    inApp: z.array(z.string()).nullable(),
    email: z.array(z.string()).nullable(),
  }),
  // What the processor actually uses.
  effective: channelStrategiesSchema,
});

export const recipientPoliciesSchema = z
  .object({
    strategies: z.array(
      z.object({ key: strategySchema, label: z.string(), description: z.string() }),
    ),
    // Every category, in order; empty `events` when it has no notifications yet.
    categories: z.array(
      z.object({
        category: z.enum(NOTIFICATION_CATEGORIES),
        label: z.string(),
        events: z.array(policyEventSchema),
      }),
    ),
  })
  .openapi('NotificationRecipientPolicies');
