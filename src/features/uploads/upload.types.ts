import type { DbClient } from '../../db/client.js';
import type { DocumentKindSnapshot } from '../../db/schema/index.js';
import type { BomType, PortalType } from '../../shared/constants/constants.js';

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
  /**
   * The face of the org this upload belongs to, recorded on the `documents` row and used to
   * scope every later read. Comes from the portal the request arrived through, so a caller
   * cannot file something under the other face of their own company.
   */
  portalType: PortalType;
  // Null when the request acts for a customer (`actForCustomer`): the file records no uploader.
  membershipId: string | null;
  userId: string;
  /**
   * The project the files belong to, when the caller already knows it. Optional because
   * the typed engineering uploads (BOM, Gerber, PnP) deliberately precede their project
   * and are claimed by a later create; a general document usually arrives after.
   */
  projectId?: string;
  /**
   * The document kind the caller picked, resolved and frozen by the controller. Only the general
   * `document` type carries one from the caller; the pipeline labels a BOM, Gerber or Pick &
   * Place with its own type's kind, and every other type with none.
   */
  kindSnapshot?: DocumentKindSnapshot;
  /**
   * The kind of BOM a `bom` upload holds. Always set for `bom` — the controller rejects one
   * without it — and absent on every other upload.
   */
  bomType?: BomType;
}

/**
 * Context for a DELETE. Same identity as an upload, but the face is OPTIONAL: platform staff
 * act on both sides of an org, and `filekey` is unique, so (org, keys) already names the
 * rows. The customer and vendor routes always pass it — without it a vendor-side member
 * could delete customer files by quoting their keys.
 */
export type DeleteContext = Omit<
  UploadContext,
  'portalType' | 'projectId' | 'kindSnapshot' | 'bomType'
> & {
  portalType?: PortalType;
};

/**
 * The per-file-type strategy. The shared pipeline does common validation (config),
 * S3 storage and the `documents` record; each type may plug in two OPTIONAL hooks:
 *
 *  - `process` runs BEFORE the file is uploaded. Type-specific validation and/or
 *    extraction (e.g. BOM: send the Excel to the AI, parse it, throw if the
 *    format is wrong). Throwing aborts everything — nothing is stored. Its return
 *    value flows into `persist`.
 *  - `persist` runs AFTER the upload, in the SAME transaction as the `documents`
 *    insert, and receives that row's id to use as its own primary key. Save the file
 *    (+ processed data) to the type's own table and return a per-type response shape.
 *
 * Both are optional. A "store-only" type — the general `document`, which has no table
 * of its own beyond `documents` — needs no handler at all: just a config entry.
 */
export interface UploadHandler<TData = unknown, TResult = unknown> {
  process?: (file: UploadedFile, ctx: UploadContext) => Promise<TData>;
  persist?: (input: {
    file: UploadedFile;
    ctx: UploadContext;
    /**
     * The id of the `documents` row already written for this file in this transaction.
     * The typed tables take it as their OWN primary key — one file, one identity — so a
     * handler must insert with this id rather than minting a fresh one.
     */
    documentId: string;
    s3Key: string;
    location: string;
    data: TData;
  }) => Promise<TResult>;
  /**
   * Clean up the type's own records for the given S3 keys, before they're deleted
   * from S3 (e.g. remove `bom_files` rows). Store-only types omit this.
   */
  remove?: (keys: string[], ctx: DeleteContext) => Promise<void>;
}

/**
 * Handlers are built per request with a DbClient (DI). The pipeline rebuilds them against
 * the transaction that also writes `documents`, so a handler's writes and that record
 * commit or roll back together.
 */
export type UploadHandlerFactory = (db: DbClient) => UploadHandler;
