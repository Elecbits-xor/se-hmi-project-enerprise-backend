import { z } from '../../shared/zod.js';

/**
 * Box build requirement files as a VENDOR opens them: a file the customer attached to a
 * requirement section, with a short-lived download link.
 *
 * `filekey` is deliberately absent. The bytes are reachable only through `downloadUrl`,
 * minted per request after the RFQ gate; a key handed to a counterparty would be a
 * credential-shaped string with no gate behind it.
 */
export const boxbuildProjectFileSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    // What the file is to a human ('boxbuild-attachment', 'bom', …); nullable as on documents.
    kind: z.string().nullable(),
    filename: z.string(),
    filetype: z.string(),
    filesize: z.number().int(),
    createdAt: z.string().datetime(),
    // Presigned GET, valid for a few minutes. Never store it.
    downloadUrl: z.string().url(),
  })
  .openapi('BoxBuildProjectFile');

export type BoxBuildProjectFile = z.infer<typeof boxbuildProjectFileSchema>;
