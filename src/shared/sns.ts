import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { env } from '../config/env.js';

/**
 * Minimal SNS publishing, shared by the API (notify) and the notification Lambdas.
 *
 * Unlike email/S3 the client is built unconditionally: whether a topic is configured is the
 * caller's decision (each caller publishes to a different topic), and building a client opens no
 * connection. Errors are NOT swallowed here — the caller knows whether a failed publish is fatal.
 */
const client = new SNSClient({
  region: env.notifications.snsRegion,
  // Bound the call: notify() runs inside a request, so a stalled publish must not hang it.
  requestHandler: new NodeHttpHandler({ connectionTimeout: 3000, requestTimeout: 5000 }),
});

/** Publish `body` as JSON to `topicArn`. `attributes` become String message attributes, which
 *  subscribers can filter on without parsing the body. Returns SNS's message id. */
export const publishMessage = async (
  topicArn: string,
  body: unknown,
  attributes: Record<string, string> = {},
): Promise<string | undefined> => {
  const res = await client.send(
    new PublishCommand({
      TopicArn: topicArn,
      Message: JSON.stringify(body),
      MessageAttributes: Object.fromEntries(
        Object.entries(attributes).map(([name, value]) => [
          name,
          { DataType: 'String', StringValue: value },
        ]),
      ),
    }),
  );
  return res.MessageId;
};
