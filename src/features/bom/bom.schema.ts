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
    extractedBom: z.unknown(),
    updatedBom: z.unknown(),
    createdAt: z.string().datetime(),
  })
  .openapi('BomFile');
