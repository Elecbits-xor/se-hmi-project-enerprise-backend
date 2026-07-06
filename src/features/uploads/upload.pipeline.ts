import createError from 'http-errors';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { deleteObjects, putObject } from '../../shared/s3.js';
import type { UploadConfig } from './upload.config.js';
import type { UploadContext, UploadHandler, UploadedFile } from './upload.types.js';

/** Keep S3 keys clean and bounded while staying recognisable. */
const safeName = (name: string): string =>
  name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);

/** Validate one file against the type's config (extension, MIME, size, empty). */
const assertValid = (file: UploadedFile, config: UploadConfig): void => {
  if (file.size === 0) throw createError(422, `File "${file.originalName}" is empty`);
  if (file.size > config.maxBytes) {
    throw createError(413, `File "${file.originalName}" exceeds the size limit`);
  }
  const ext = extname(file.originalName).toLowerCase();
  if (config.extensions.length > 0 && !config.extensions.includes(ext)) {
    throw createError(400, `File "${file.originalName}" has an unsupported extension`);
  }
  if (config.mimeTypes.length > 0 && !config.mimeTypes.includes(file.mimeType)) {
    throw createError(400, `File "${file.originalName}" has an unsupported content type`);
  }
};

export interface UploadOutcome {
  filename: string;
  key: string;
  location: string;
  result: unknown; // whatever the handler's persist returned
}

/**
 * Run the shared upload pipeline for a batch of files.
 *
 * Three phases so nothing is stored until every file is known-good:
 *   1. validate all files against the config,
 *   2. run each type's `process` (e.g. AI parse) — a reject here uploads nothing,
 *   3. for each file: upload to S3, then `persist`.
 */
export const runUploads = async (
  config: UploadConfig,
  handler: UploadHandler | undefined,
  files: UploadedFile[],
  ctx: UploadContext,
): Promise<UploadOutcome[]> => {
  // Phase 1 — cheap, type-agnostic checks.
  for (const file of files) assertValid(file, config);

  // Phase 2 — type-specific pre-processing (may reject before anything is stored).
  const processed: unknown[] = [];
  for (const file of files) {
    processed.push(handler?.process ? await handler.process(file, ctx) : undefined);
  }

  // Phase 3 — store, then persist (if the type has a handler; store-only types
  // skip persist and just get their key/location back).
  const outcomes: UploadOutcome[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const key = `${config.keyPrefix}/${ctx.orgId}/${randomUUID()}-${safeName(file.originalName)}`;
    const location = await putObject({
      key,
      body: file.buffer,
      contentType: file.mimeType,
    });
    let result: unknown;
    if (handler?.persist) {
      try {
        result = await handler.persist({
          file,
          ctx,
          s3Key: key,
          location,
          data: processed[i],
        });
      } catch (err) {
        // Persist failed after the object was stored — remove the orphan, then rethrow.
        await deleteObjects([key]).catch(() => {});
        throw err;
      }
    }
    outcomes.push({ filename: file.originalName, key, location, result });
  }
  return outcomes;
};

/**
 * Delete a batch of files by S3 key. Every key must live under this org+type's
 * prefix (`<keyPrefix>/<orgId>/…`) so a caller can only delete their own org's
 * files.
 *
 * Records are removed BEFORE the S3 objects on purpose: if the DB delete fails,
 * nothing is removed from S3 (no row left dangling to a missing object). A later
 * S3 failure only orphans the object, which is harmless and sweepable.
 */
export const runDeletes = async (
  config: UploadConfig,
  handler: UploadHandler | undefined,
  keys: string[],
  ctx: UploadContext,
): Promise<void> => {
  const prefix = `${config.keyPrefix}/${ctx.orgId}/`;
  for (const key of keys) {
    if (!key.startsWith(prefix)) {
      throw createError(403, 'Not allowed to delete a file outside this organization');
    }
  }

  if (handler?.remove) await handler.remove(keys, ctx);
  await deleteObjects(keys);
};
