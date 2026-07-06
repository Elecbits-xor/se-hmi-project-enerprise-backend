import { z } from '../../shared/zod.js';

/** Request body for deleting files by their S3 keys. */
export const deleteFilesSchema = z.object({
  keys: z.array(z.string().min(1)).min(1).max(1000),
});
export type DeleteFilesInput = z.infer<typeof deleteFilesSchema>;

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
        filename: z.string(),
        key: z.string(),
        location: z.string(),
        result: z.unknown(),
      }),
    ),
  })
  .openapi('UploadResponse');
