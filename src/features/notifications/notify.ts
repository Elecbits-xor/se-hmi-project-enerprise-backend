import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db } from '../../db/index.js';
import { sendMessage } from '../../shared/sqs.js';
import { notificationEventSchema } from './events/index.js';
import { catalogue } from './notifications.catalogue.js';
import { EVENT_ENVELOPE_VERSION, SETTING_ANY } from './notifications.constants.js';
import {
  createNotificationsRepository,
  type NotificationsRepository,
} from './notifications.repository.js';
import { effectiveChannels } from './notifications.settings.policy.js';
import type { NotificationEventType, NotifyInput } from './notifications.types.js';
import { rules } from './rules/index.js';

/**
 * notify — how a feature announces that something happened. It stamps the event with an id and
 * time, validates it against the catalogue and sends it to the events queue; the notification
 * processor Lambda takes it from there (docs/42).
 *
 * Call it AFTER the action's transaction commits, never inside it: publishing from inside could
 * announce a write that then rolls back.
 *
 * It never throws. The action has already committed by the time it runs, so failing the request
 * would only tell the user an action failed that actually succeeded. A lost event costs a missing
 * notification, so every failure is logged at error WITH the full event, enough to replay it.
 *
 * Before sending, it drops an event the platform has switched off on every channel — in
 * `notify()` rather than the service wrapper, so code that calls it directly (webhooks, crons)
 * is held to the same switches. Only the category and event levels are checked here; scope
 * and org settings need the recipients, so the processor applies those (docs/44). A failed
 * settings read sends the event anyway: the processor checks again, and a lookup error must
 * not quietly drop notifications.
 */
export const createNotifier = (
  deps: { settings: Pick<NotificationsRepository, 'listPlatformSettings'> } = {
    settings: createNotificationsRepository(db),
  },
) => {
  /** Whether the platform has switched this event off on every channel it could use. */
  const isSwitchedOff = async (type: NotificationEventType): Promise<boolean> => {
    const entry = catalogue[type];
    if (entry.mandatory) return false;
    const key = { category: entry.category, eventType: type, scope: SETTING_ANY };
    try {
      const channels = effectiveChannels(
        await deps.settings.listPlatformSettings(key),
        key,
        {
          mandatory: false,
          sendEmail: rules[type].sendEmail === true,
        },
      );
      return !channels.inApp && !channels.email;
    } catch (err) {
      logger.warn({ err, type }, 'Notification settings read failed; sending the event');
      return false;
    }
  };

  const notify = async (input: NotifyInput): Promise<void> => {
    const event = {
      ...input,
      eventId: randomUUID(),
      version: EVENT_ENVELOPE_VERSION,
      occurredAt: new Date().toISOString(),
    };

    const parsed = notificationEventSchema.safeParse(event);
    if (!parsed.success) {
      logger.error({ event, issues: parsed.error.issues }, 'Notification event invalid');
      return;
    }

    if (await isSwitchedOff(parsed.data.type)) {
      logger.info(
        { eventId: event.eventId, type: event.type },
        'Notification event dropped (switched off by the platform)',
      );
      return;
    }

    const queueUrl = env.notifications.eventsQueueUrl;
    if (!queueUrl) {
      // Dev fallback, like sendEmail without SES: record the event instead of sending it.
      logger.info({ event: parsed.data }, 'Notification event not sent (SQS disabled)');
      return;
    }

    try {
      const messageId = await sendMessage(queueUrl, parsed.data);
      logger.debug(
        { eventId: event.eventId, type: event.type, messageId },
        'Notification event sent',
      );
    } catch (err) {
      logger.error({ err, event: parsed.data }, 'Notification event send failed');
    }
  };

  return { notify };
};

export type Notifier = ReturnType<typeof createNotifier>;

/** The shared notifier — stateless, so one instance serves every caller. */
export const notifier = createNotifier();
