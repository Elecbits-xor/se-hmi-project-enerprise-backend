import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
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

/**
 * Duplicate an object within the bucket, returning the new object's URL.
 *
 * Server-side: S3 copies the bytes itself, so nothing is downloaded or re-uploaded and the size
 * of the file costs us only S3's own time.
 *
 * Used when a file has to become a SECOND, independently owned object rather than a second
 * reference to the same one — Elecbits copying a customer's project is the case that needs it.
 * The customer's BOM may carry their name in a header row, so Elecbits has to be able to replace
 * or delete the file before its own vendors see it, and neither can be allowed to touch the
 * customer's original. Two owners of one object cannot give both of them that.
 */
export const copyObject = async (input: {
  sourceKey: string;
  destinationKey: string;
}): Promise<string> => {
  const bucket = requireBucket();
  await client!.send(
    new CopyObjectCommand({
      Bucket: bucket,
      // CopySource is bucket-qualified and must be URL-encoded — a key with a space or a
      // non-ASCII character is rejected outright otherwise, and BOM filenames routinely have both.
      CopySource: encodeURI(`${bucket}/${input.sourceKey}`),
      Key: input.destinationKey,
    }),
  );
  const encodedKey = input.destinationKey.split('/').map(encodeURIComponent).join('/');
  return `https://${bucket}.s3.${env.s3.region}.amazonaws.com/${encodedKey}`;
};

// A download link is minted fresh on each request, so it only needs to outlive
// the round-trip to the client and the click that follows.
const DOWNLOAD_URL_TTL_SECONDS = 300;

/**
 * Presign a time-limited GET URL for a private object. The signature *is* the
 * authorization, so the URL must never be stored — it's generated per request and
 * expires quickly. The route that calls this still enforces auth + org ownership
 * before minting it.
 */
export const presignGetUrl = async (
  key: string,
  expiresIn: number = DOWNLOAD_URL_TTL_SECONDS,
): Promise<string> => {
  const bucket = requireBucket();
  return getSignedUrl(client!, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn,
  });
};

/**
 * Read an object's bytes back, for a file the server has to parse after it was stored (a box
 * build BOM is kept as a plain attachment). This buffers the whole object, which is fine for
 * files the upload limits already bound.
 */
export const getObjectBuffer = async (key: string): Promise<Buffer> => {
  const bucket = requireBucket();
  const response = await client!.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!response.Body) throw createError(502, 'Stored file came back empty');
  return Buffer.from(await response.Body.transformToByteArray());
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
