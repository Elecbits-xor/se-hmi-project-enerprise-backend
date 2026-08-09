import { z } from '../../shared/zod.js';

/**
 * Gerber file response. Unlike a BOM there is no parsed payload — the archive is
 * forwarded to the fab vendor as-is, so the response is metadata plus a way to
 * fetch the bytes.
 */
export const gerberFileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filelocation: z.string(),
    filekey: z.string(),
    // Short-lived presigned S3 GET URL for the archive, minted per request.
    presignedUrl: z.string().url(),
    createdAt: z.string().datetime(),
  })
  .openapi('GerberFile');
