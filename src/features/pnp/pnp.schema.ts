import { z } from '../../shared/zod.js';

/**
 * PNP (Pick & Place / centroid) file response. Metadata plus a way to fetch the
 * bytes — the centroid isn't parsed yet, so there is no per-designator payload
 * here. When the parser lands it adds `columnMapping` / `detectedHeaders` /
 * `componentCount`, and the placements are served by their own paginated endpoint.
 */
export const pnpFileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filelocation: z.string(),
    filekey: z.string(),
    // Short-lived presigned S3 GET URL for the original file, minted per request.
    presignedUrl: z.string().url(),
    createdAt: z.string().datetime(),
  })
  .openapi('PnpFile');
