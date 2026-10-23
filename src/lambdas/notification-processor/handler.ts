import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { env } from '../../config/env.js';
import { notificationEventSchema } from '../../features/notifications/events/index.js';
import { processEvent } from '../../features/notifications/notifications.processor.service.js';
import { createNotificationsRepository } from '../../features/notifications/notifications.repository.js';
import { createPermissionsRepository } from '../../features/permissions/permissions.repository.js';
import { sendMessageBatch } from '../../shared/sqs.js';
import { db, logger } from '../shared/bootstrap.js';

/**
 * notification-processor Lambda — consumes the events queue (docs/42). For each event: resolve
 * who to notify, write their inbox rows and email deliveries, then queue the emails.
 *
 * Partial-batch responses: a record that throws is reported in `batchItemFailures`, so SQS
 * redelivers only that one and, after the queue's max receives, moves it to the DLQ. Requires
 * "Report batch item failures" on the trigger, or a single failure retries the whole batch.
 */
const deps = {
  repo: createNotificationsRepository(db),
  permissions: createPermissionsRepository(db),
};

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];

  // One record at a time: the container holds a single DB connection, so running them in
  // parallel would only queue on it.
  for (const record of event.Records) {
    const { messageId } = record;

    let body: unknown;
    try {
      body = JSON.parse(record.body);
    } catch {
      body = undefined;
    }
    const parsed = notificationEventSchema.safeParse(body);
    if (!parsed.success) {
      // A poison message: no retry can make it valid, so acknowledge it rather than let it cycle
      // to the DLQ. The full body is logged so it can be fixed and replayed by hand.
      logger.error(
        { messageId, body: record.body, issues: parsed.error.issues },
        'notification event invalid; dropped',
      );
      continue;
    }
    const notification = parsed.data;

    try {
      const jobs = await processEvent(notification, deps);
      if (jobs.length > 0) {
        const queueUrl = env.notifications.emailQueueUrl;
        if (!queueUrl) throw new Error('NOTIF_EMAIL_QUEUE_URL is not set');
        await sendMessageBatch(queueUrl, jobs);
      }
      logger.info(
        { eventId: notification.eventId, type: notification.type, emails: jobs.length },
        'notification event processed',
      );
    } catch (err) {
      logger.error(
        { err, messageId, eventId: notification.eventId, type: notification.type },
        'notification event failed; will be retried',
      );
      batchItemFailures.push({ itemIdentifier: messageId });
    }
  }

  return { batchItemFailures };
};
