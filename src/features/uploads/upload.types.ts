import type { DbClient } from '../../db/client.js';

/** A received file (multer memory storage), normalised for handlers. */
export interface UploadedFile {
  originalName: string;
  mimeType: string;
  size: number;
  buffer: Buffer;
}

/** Request-scoped context passed to every handler. */
export interface UploadContext {
  orgId: string;
  membershipId: string;
  userId: string;
}

/**
 * The per-file-type strategy. The shared pipeline does common validation (config)
 * and S3 storage; each type may plug in two OPTIONAL hooks:
 *
 *  - `process` runs BEFORE the file is uploaded. Type-specific validation and/or
 *    extraction (e.g. BOM: send the Excel to the AI, parse it, throw if the
 *    format is wrong). Throwing aborts everything — nothing is stored. Its return
 *    value flows into `persist`.
 *  - `persist` runs AFTER the upload. Save the file (+ processed data) to the
 *    type's own table and return a per-type response shape.
 *
 * Both are optional. A "store-only" type (just push to S3, no dedicated table —
 * its metadata lives on e.g. the project record) needs no handler at all: just a
 * config entry. The pipeline then returns the file's key/location.
 */
export interface UploadHandler<TData = unknown, TResult = unknown> {
  process?: (file: UploadedFile, ctx: UploadContext) => Promise<TData>;
  persist?: (input: {
    file: UploadedFile;
    ctx: UploadContext;
    s3Key: string;
    location: string;
    data: TData;
  }) => Promise<TResult>;
  /**
   * Clean up the type's own records for the given S3 keys, after they're deleted
   * from S3 (e.g. remove `bom_files` rows). Store-only types omit this.
   */
  remove?: (keys: string[], ctx: UploadContext) => Promise<void>;
}

/** Handlers are built per request with the request-scoped DbClient (DI). */
export type UploadHandlerFactory = (db: DbClient) => UploadHandler;
