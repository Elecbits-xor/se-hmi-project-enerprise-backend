import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { publishMessage } from '../../shared/sns.js';
import {
  EVENT_ENVELOPE_VERSION,
  notificationEventSchema,
  type NotifyInput,
} from './events/index.js';

/**
 * notify — how a feature announces that something happened. It stamps the event with an id and
 * time, validates it against the catalogue and publishes it to the events topic; the notification
 * processor Lambda takes it from there (docs/42).
 *
 * Call it AFTER the action's transaction commits, never inside it: publishing from inside could
 * announce a write that then rolls back.
 *
 * It never throws. The action has already committed by the time it runs, so failing the request
 * would only tell the user an action failed that actually succeeded. A lost event costs a missing
 * notification, so every failure is logged at error WITH the full event, enough to replay it.
 */
export const createNotifier = () => {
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

    const topicArn = env.notifications.eventsTopicArn;
    if (!topicArn) {
      // Dev fallback, like sendEmail without SES: record the event instead of publishing it.
      logger.info(
        { event: parsed.data },
        'Notification event not published (SNS disabled)',
      );
      return;
    }

    try {
      const messageId = await publishMessage(topicArn, parsed.data, {
        type: parsed.data.type,
      });
      logger.debug(
        { eventId: event.eventId, type: event.type, messageId },
        'Notification event published',
      );
    } catch (err) {
      logger.error({ err, event: parsed.data }, 'Notification event publish failed');
    }
  };

  return { notify };
};

export type Notifier = ReturnType<typeof createNotifier>;

/** The shared notifier — stateless, so one instance serves every caller. */
export const notifier = createNotifier();
