import { z } from '../zod.js';

/**
 * What a generated PDF download returns (the NCR and CAPA reports, the GRN labels): a
 * short-lived link to the stored PDF, and the `documents` row it is filed under, the way the PO
 * and PI are. The link is signed as an attachment, so following it saves the file instead of
 * opening it.
 */
export const filedReportDownloadSchema = z
  .object({
    documentId: z.string().uuid(),
    downloadUrl: z.string().url(),
    filename: z.string(),
    // True when this request rendered the PDF; false when the stored copy was still current.
    regenerated: z.boolean(),
  })
  .openapi('FiledReportDownload');

export type FiledReportDownload = z.infer<typeof filedReportDownloadSchema>;
