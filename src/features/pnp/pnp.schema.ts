import { z } from '../../shared/zod.js';

/**
 * PNP (Pick & Place / centroid) file response. Metadata, a way to fetch the bytes, and
 * `extractedPnp` — the parser's placement rows keyed by their detected header labels
 * (the same role `extractedBom` plays for a BOM). The further parse-derived fields
 * (`columnMapping` / `detectedHeaders` / `componentCount`) and a paginated placements
 * endpoint land with the `pnp_components` table.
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
    extractedPnp: z.unknown(),
    updatedPnp: z.unknown(),
    createdAt: z.string().datetime(),
  })
  .openapi('PnpFile');

/**
 * Body for saving user-edited placements into `updated_pnp`. Unlike the BOM, P&P rows are
 * NOT merged — each placement is its own line, so this is stored as sent.
 */
export const updatePnpSchema = z.object({
  updatedPnp: z.array(
    z.object({
      designator: z.string(),
      layer: z.string(),
      centerX: z.number(),
      centerY: z.number(),
      rotation: z.number(),
      comment: z.string().optional(),
      // Stored normalized: trimmed + uppercased, so the same part reads identically
      // however the user typed it.
      mpn: z.string().trim().toUpperCase().optional(),
    }),
  ),
});

export type UpdatePnpInput = z.infer<typeof updatePnpSchema>;
