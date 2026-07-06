import { DeleteObjectsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import createError from 'http-errors';
import { env } from '../config/env.js';

/**
 * Minimal S3 access for file uploads. The bucket is optional in config so the
 * app can boot without it — uploads then fail with a clear 500 until it's set.
 */
const client = env.s3.bucket
  ? new S3Client({
      region: env.s3.region,
      // Bound the request so a stalled S3 call can't hang the request thread.
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 5000,
        requestTimeout: 60000,
      }),
    })
  : undefined;

const requireBucket = (): string => {
  if (!client || !env.s3.bucket) {
    throw createError(500, 'File uploads are not configured (S3_BUCKET missing)');
  }
  return env.s3.bucket;
};

/** Store an object and return its virtual-hosted URL. */
export const putObject = async (input: {
  key: string;
  body: Buffer;
  contentType: string;
}): Promise<string> => {
  const bucket = requireBucket();
  await client!.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
    }),
  );
  // Encode each path segment (keeping the `/` separators) so keys with spaces or
  // special characters produce a valid URL.
  const encodedKey = input.key.split('/').map(encodeURIComponent).join('/');
  return `https://${bucket}.s3.${env.s3.region}.amazonaws.com/${encodedKey}`;
};

/** Delete objects by key. S3 DeleteObjects handles up to 1000 keys per call. */
export const deleteObjects = async (keys: string[]): Promise<void> => {
  if (keys.length === 0) return;
  const bucket = requireBucket();
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    await client!.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }),
    );
  }
};
