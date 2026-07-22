import { z } from '../../shared/zod.js';

/**
 * BOM file response (the GET-parsed endpoint). `extractedBom` is the AI's
 * original parse; `updatedBom` is the user-edited version (null until edited).
 */
export const bomFileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filelocation: z.string(),
    filekey: z.string(),
    // Short-lived presigned S3 GET URL for the original file, minted per request.
    presignedUrl: z.string().url(),
    extractedBom: z.unknown(),
    updatedBom: z.unknown(),
    // Original rows collapsed by the MPN-merge (only the MPNs that had duplicates),
    // so the UI can show what was merged. Null until the BOM is edited.
    mergedSourceRows: z.unknown(),
    createdAt: z.string().datetime(),
  })
  .openapi('BomFile');

/**
 * Body for saving a user-edited BOM into `updated_bom`. Individual line-item keys
 * aren't fixed here (the BOM mirrors the AI parse the client edited), so we only
 * require an array of objects — never a scalar, null, or bare object.
 */
export const updateBomSchema = z.object({
  updatedBom: z.array(
    z.object({
      mpn: z.string(),
      quantity: z.number().int().positive(),
      description: z.string().optional(),
      manufacturer: z.string().optional(),
      designator: z.string().optional(),
      comment: z.string().optional(),
    }),
  ),
});

export type UpdateBomInput = z.infer<typeof updateBomSchema>;
