import { z } from '../../shared/zod.js';
import { NOTIFICATION_CATEGORIES } from './notifications.constants.js';

/**
 * Request and response schemas for the notification settings endpoints (docs/44). Two audiences:
 * an org switches its whole notification system per channel; only Elecbits switches categories
 * and single events. Everything is on until someone switches it off.
 */

const channelsSchema = z.object({ inApp: z.boolean(), email: z.boolean() });

// --- Org: one switch per channel for the whole notification system ---------------------------

export const orgNotificationSettingsSchema = channelsSchema.openapi(
  'OrgNotificationSettings',
  {
    description:
      "The org face's notifications per channel. Mandatory ones go out regardless.",
  },
);

export const updateOrgNotificationSettingsSchema = channelsSchema
  .partial()
  .strict()
  .refine((body) => body.inApp !== undefined || body.email !== undefined, {
    message: 'Send inApp, email or both',
  })
  .openapi('UpdateOrgNotificationSettings');

// --- Platform: categories and single events ------------------------------------------------------

const platformChangeSchema = z
  .object({
    category: z.enum(NOTIFICATION_CATEGORIES),
    // '*' switches the whole category; an event type switches that event only.
    eventType: z.string().min(1).max(100),
    inApp: z.boolean(),
    email: z.boolean(),
  })
  .strict();

export const updatePlatformNotificationSettingsSchema = z
  .object({ settings: z.array(platformChangeSchema).min(1).max(100) })
  .strict()
  .openapi('UpdatePlatformNotificationSettings');

const platformEventSchema = z.object({
  eventType: z.string(),
  label: z.string(),
  description: z.string(),
  mandatory: z.boolean(),
  // false: the event never emails, so its email switch changes nothing.
  emails: z.boolean(),
  enabled: channelsSchema,
});

const platformEndpointSchema = z.object({
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string(),
  events: z.array(platformEventSchema),
});

export const platformNotificationSettingsSchema = z
  .object({
    categories: z.array(
      z.object({
        category: z.enum(NOTIFICATION_CATEGORIES),
        label: z.string(),
        // The category-level switch (`eventType: '*'`).
        enabled: channelsSchema,
        endpoints: z.array(platformEndpointSchema),
      }),
    ),
  })
  .openapi('PlatformNotificationSettings');
