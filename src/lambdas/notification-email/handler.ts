import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { deliverEmail } from '../../features/notifications/notifications.email.service.js';
import { emailJobSchema } from '../../features/notifications/notifications.processor.service.js';
import { createNotificationsRepository } from '../../features/notifications/notifications.repository.js';
import { sendEmail } from '../../shared/email.js';
import { db, logger } from '../shared/bootstrap.js';

/**
 * notification-email Lambda — consumes the email queue (docs/42) and sends each job through SES,
 * recording the outcome on its `email_deliveries` row. A job for one of an event's fixed
 * addresses has no row, so its outcome is only logged.
 *
 * Only a retryable failure is reported in `batchItemFailures`; sent, skipped (a duplicate) and
 * permanently failed jobs are acknowledged. The trigger's batch size and maximum concurrency are
 * what keep the send rate inside SES's limit.
 */
const deps = { repo: createNotificationsRepository(db), send: sendEmail };

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];

  for (const record of event.Records) {
    const { messageId } = record;

    let body: unknown;
    try {
      body = JSON.parse(record.body);
    } catch {
      body = undefined;
    }
    const parsed = emailJobSchema.safeParse(body);
    if (!parsed.success) {
      // Poison: acknowledge rather than cycle it. Logged without the body — it holds an address
      // and the rendered email.
      logger.error(
        { messageId, issues: parsed.error.issues },
        'email job invalid; dropped',
      );
      continue;
    }
    const job = parsed.data;

    try {
      const outcome = await deliverEmail(job, deps);
      const log = {
        messageId,
        deliveryId: job.deliveryId,
        fixedAddress: job.deliveryId === undefined,
        outcome,
      };
      if (outcome === 'failed')
        logger.error(log, 'notification email failed permanently');
      else if (outcome === 'unrecorded')
        logger.error(
          log,
          'notification email sent but its delivery row was not marked sent',
        );
      else if (outcome === 'retry')
        logger.warn(log, 'notification email failed; will be retried');
      else logger.info(log, 'notification email handled');
      if (outcome === 'retry') batchItemFailures.push({ itemIdentifier: messageId });
    } catch (err) {
      // The DB failed before anything was sent (the claim, or recording a failed send) — let SQS
      // redeliver.
      logger.error({ err, messageId, deliveryId: job.deliveryId }, 'email job errored');
      batchItemFailures.push({ itemIdentifier: messageId });
    }
  }

  return { batchItemFailures };
};
