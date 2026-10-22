import createError from 'http-errors';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { DbClient } from '../../db/client.js';
import type { DocumentKindSnapshot } from '../../db/schema/index.js';
import { deleteObjects, putObject } from '../../shared/s3.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';
import { createDocumentsService } from '../documents/documents.service.js';
import {
  createDocumentKindRepository,
  createDocumentKindService,
  toDocumentKindSnapshot,
} from '../document-kind/index.js';
import { UPLOAD_CONFIGS, type UploadConfig, type UploadType } from './upload.config.js';
import { resolveHandler } from './upload.registry.js';
import type { DeleteContext, UploadContext, UploadedFile } from './upload.types.js';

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

const documentsService = (db: DbClient) =>
  createDocumentsService({ repo: createDocumentsRepository(db) });

// The upload types a person files under a document kind of the same code. The rest — box build
// and chat attachments, inward photos, production media — carry no kind at all.
const TYPED_KIND_CODES: readonly UploadType[] = ['bom', 'gerber', 'pnp'];

/**
 * The kind a batch is labelled with: the caller's pick for a general document (resolved by the
 * controller), the type's own kind for a BOM, Gerber or Pick & Place, and none otherwise. A typed
 * kind that is missing or withdrawn leaves the file unlabelled rather than failing an upload the
 * user did nothing wrong in.
 */
const batchKindSnapshot = async (
  db: DbClient,
  fileType: UploadType,
  ctx: UploadContext,
): Promise<DocumentKindSnapshot | null> => {
  if (ctx.kindSnapshot) return ctx.kindSnapshot;
  if (!TYPED_KIND_CODES.includes(fileType)) return null;
  const kind = await createDocumentKindService({
    repo: createDocumentKindRepository(db),
  }).findActive(fileType);
  return kind ? toDocumentKindSnapshot(kind) : null;
};

export interface UploadOutcome {
  /**
   * The `documents` row written for this file. Returned because for a store-only type
   * that row IS the record — there is no handler `result` to carry it — and a caller
   * that cannot name it cannot reference the file afterwards. Box Build section payloads
   * are the case in point: `fileRefSchema` requires a `documentId`, so without this the
   * only way to save an attachment would be to guess one.
   */
  documentId: string;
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
 *   3. for each file: upload to S3, then record it.
 *
 * EVERY upload is written to `documents`, whatever its type. The typed features keep their
 * own tables (`bom_files`, …) for the data they parse out of a file, but a single table that
 * knows about every file an org has is what lets "all the paperwork for this project" be one
 * query — so that record belongs here, beside the S3 write, rather than in each handler.
 * It and the handler's own row share one transaction, so neither can exist without the other.
 */
export const runUploads = async (
  db: DbClient,
  fileType: UploadType,
  files: UploadedFile[],
  ctx: UploadContext,
): Promise<UploadOutcome[]> => {
  const config = UPLOAD_CONFIGS[fileType];

  // Phase 1 — cheap, type-agnostic checks.
  for (const file of files) assertValid(file, config);

  // Phase 2 — type-specific pre-processing (may reject before anything is stored). This runs
  // across the WHOLE batch before any file is stored, so it can't sit inside the per-file
  // transaction below; only `process` is wanted here, so that hook is taken on its own
  // rather than keeping a second handler in scope. Bound to the plain db because `process`
  // doesn't write, and an AI parse would otherwise hold a pooled connection for its duration.
  const preprocess = resolveHandler(fileType, db)?.process;
  const processed: unknown[] = [];
  for (const file of files) {
    processed.push(preprocess ? await preprocess(file, ctx) : undefined);
  }

  // One kind for the whole batch, looked up once rather than per file.
  const kindSnapshot = await batchKindSnapshot(db, fileType, ctx);

  // Phase 3 — store, then record. A store-only type (the general `document`) has no handler
  // at all: its `documents` row IS the persist.
  const outcomes: UploadOutcome[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const key = `${config.keyPrefix}/${ctx.orgId}/${randomUUID()}-${safeName(file.originalName)}`;
    const location = await putObject({
      key,
      body: file.buffer,
      contentType: file.mimeType,
    });
    try {
      const result = await db.transaction(async (tx) => {
        // First, because it is the supertype: the typed row below reuses this id.
        const documentId = await documentsService(tx).recordUpload({
          orgId: ctx.orgId,
          portalType: ctx.portalType,
          membershipId: ctx.membershipId,
          projectId: ctx.projectId,
          kindSnapshot,
          filename: file.originalName,
          filetype: file.mimeType,
          location,
          key,
          size: file.size,
        });
        // Resolved against the transaction, not `db`: `persist` writes the type's own row,
        // which has to commit or roll back with the `documents` record above. The phase-2
        // resolve can't be reused — it is bound to the pool, so its writes would land
        // outside this BEGIN/COMMIT.
        const txHandler = resolveHandler(fileType, tx);
        const handlerResult = txHandler?.persist
          ? await txHandler.persist({
              file,
              ctx,
              documentId,
              s3Key: key,
              location,
              data: processed[i],
            })
          : undefined;
        // Both, not just the handler's value: `documentId` is minted inside this closure
        // and a store-only type has no handler to carry it out.
        return { documentId, handlerResult };
      });
      outcomes.push({
        documentId: result.documentId,
        filename: file.originalName,
        key,
        location,
        result: result.handlerResult,
      });
    } catch (err) {
      // The database work failed after the object was stored — remove the orphan, then
      // rethrow. The transaction has already rolled back, so nothing points at it.
      await deleteObjects([key]).catch(() => {});
      throw err;
    }
  }
  return outcomes;
};

/**
 * Delete a batch of files by S3 key. Every key must live under this org+type's
 * prefix (`<keyPrefix>/<orgId>/…`) so a caller can only delete their own org's
 * files. On the customer and vendor trees the delete is bounded by the caller's FACE as
 * well — the key prefix alone can't tell one side of a two-faced org from the other.
 * God-mode passes no face, since it may act on either and the keys are already exact.
 *
 * A key that matches nothing — the other face, already deleted, a typo — is silently
 * skipped rather than erroring, so the call stays idempotent. One consequence: an S3 object
 * with no `documents` row can no longer be removed by naming its key. Those are orphans from
 * a failed upload, harmless and swept separately.
 *
 * Records are removed BEFORE the S3 objects on purpose: if the DB delete fails,
 * nothing is removed from S3 (no row left dangling to a missing object). A later
 * S3 failure only orphans the object, which is harmless and sweepable. The `documents`
 * row and the type's own row go in one transaction, mirroring the upload.
 */
export const runDeletes = async (
  db: DbClient,
  fileType: UploadType,
  keys: string[],
  ctx: DeleteContext,
): Promise<void> => {
  const config = UPLOAD_CONFIGS[fileType];
  const prefix = `${config.keyPrefix}/${ctx.orgId}/`;
  for (const key of keys) {
    if (!key.startsWith(prefix)) {
      throw createError(403, 'Not allowed to delete a file outside this organization');
    }
  }

  // What the caller ASKED to delete is not what gets deleted: `removeByKeys` returns only the
  // keys that passed (org, face), and everything after works from that list. A key naming the
  // org's other face therefore drops out here and reaches neither the type's own table nor
  // S3 — without which the face predicate would guard one row while the object behind it,
  // and the typed row beside it, were destroyed anyway.
  const removed = await db.transaction(async (tx) => {
    const matched = await documentsService(tx).removeByKeys(
      ctx.orgId,
      keys,
      ctx.portalType,
    );
    const handler = resolveHandler(fileType, tx);
    if (handler?.remove) await handler.remove(matched, ctx);
    return matched;
  });
  await deleteObjects(removed);
};
