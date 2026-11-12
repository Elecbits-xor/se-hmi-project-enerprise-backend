import {
  SendMessageBatchCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { env } from '../config/env.js';

/**
 * Minimal SQS sending, shared by the API (notify) and the notification Lambdas.
 *
 * Unlike email/S3 the client is built unconditionally: whether a queue is configured is the
 * caller's decision (each caller sends to a different queue), and building a client opens no
 * connection. Errors are NOT swallowed here — the caller knows whether a failed send is fatal.
 */
const client = new SQSClient({
  region: env.notifications.sqsRegion,
  // Bound the call: notify() runs inside a request, so a stalled send must not hang it.
  requestHandler: new NodeHttpHandler({ connectionTimeout: 3000, requestTimeout: 5000 }),
});

// SQS's hard limit on entries per SendMessageBatch call.
const MAX_BATCH_ENTRIES = 10;

/** Send `body` as JSON to `queueUrl`. Returns SQS's message id. */
export const sendMessage = async (
  queueUrl: string,
  body: unknown,
): Promise<string | undefined> => {
  const res = await client.send(
    new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify(body) }),
  );
  return res.MessageId;
};

/**
 * Send every body as JSON to `queueUrl`, in chunks of ten. A batch call can succeed while some of
 * its entries fail, so any failed entry is turned into a throw — the caller must not believe a
 * message was queued when it was not.
 */
export const sendMessageBatch = async (
  queueUrl: string,
  bodies: readonly unknown[],
): Promise<void> => {
  for (let start = 0; start < bodies.length; start += MAX_BATCH_ENTRIES) {
    const chunk = bodies.slice(start, start + MAX_BATCH_ENTRIES);
    const res = await client.send(
      new SendMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: chunk.map((body, i) => ({
          Id: String(i),
          MessageBody: JSON.stringify(body),
        })),
      }),
    );
    if (res.Failed && res.Failed.length > 0) {
      const codes = res.Failed.map((f) => f.Code).join(', ');
      throw new Error(
        `SQS rejected ${res.Failed.length} of ${chunk.length} messages: ${codes}`,
      );
    }
  }
};
