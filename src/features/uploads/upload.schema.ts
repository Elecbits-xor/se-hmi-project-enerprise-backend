import { BOM_TYPES, ORG_FACES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/** Request body for deleting files by their S3 keys. */
export const deleteFilesSchema = z.object({
  keys: z.array(z.string().min(1)).min(1).max(1000),
});
export type DeleteFilesInput = z.infer<typeof deleteFilesSchema>;

/**
 * The face a PLATFORM call acts on. Only the god-mode routes take this: a customer- or
 * vendor-tree caller's face comes from the tree they arrived through, and accepting it from
 * the body there would let someone file under the other side of their own company. Platform
 * staff hold neither face, so for them the target face is data about the org, like `:orgId`.
 *
 * 'platform' is deliberately not a value — a file filed under it would belong to no org's
 * side and be readable by nobody it was uploaded for.
 */
export const orgFaceSchema = z.enum(ORG_FACES);

/**
 * The kind of BOM a `bom` upload holds — electrical, mechanical or other — the same enum a
 * sourcing project stores. Required on a `bom` upload, absent on every other type.
 */
export const uploadBomTypeSchema = z.enum(BOM_TYPES);

/**
 * Upload response schema. `result` is intentionally open — each file type's
 * handler returns its own shape (BOM returns the file record + parsed BOM), so
 * the endpoint documents a common envelope with a per-type `result`.
 */
export const uploadResponseSchema = z
  .object({
    fileType: z.string(),
    files: z.array(
      z.object({
        // The `documents` row this upload wrote. Quote it back as `documentId` in any
        // payload that references the file — Box Build section attachments require it.
        documentId: z.string().uuid(),
        filename: z.string(),
        key: z.string(),
        location: z.string(),
        result: z.unknown(),
      }),
    ),
  })
  .openapi('UploadResponse');
