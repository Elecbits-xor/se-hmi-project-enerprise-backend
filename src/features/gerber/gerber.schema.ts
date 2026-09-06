import { z } from '../../shared/zod.js';

/**
 * Gerber file response: metadata, a way to fetch the bytes, and `extractedGerber` —
 * the external parser's output for the archive (board spec, stack-up, DFM report,
 * preview links), the same role `extractedBom` plays for a BOM. Typed `unknown` on
 * purpose: the payload's keys belong to that service, so this schema documents that a
 * parse is present without pinning a shape we don't own.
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
    extractedGerber: z.unknown(),
    createdAt: z.string().datetime(),
  })
  .openapi('GerberFile');
