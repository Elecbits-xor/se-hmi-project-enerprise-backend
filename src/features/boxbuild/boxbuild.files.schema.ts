import { z } from '../../shared/zod.js';
import { BOXBUILD_SECTIONS } from './boxbuild-sections/index.js';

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
    filename: z.string(),
    filetype: z.string(),
    filesize: z.number().int(),
    createdAt: z.string().datetime(),
    // Presigned GET, valid for a few minutes. Never store it.
    downloadUrl: z.string().url(),
  })
  .openapi('BoxBuildProjectFile');

export type BoxBuildProjectFile = z.infer<typeof boxbuildProjectFileSchema>;

/** One section that names a file. `boardIndex` is null exactly when the section is project-scoped. */
export const boxbuildRequirementFilePlacementSchema = z
  .object({
    section: z.enum(BOXBUILD_SECTIONS),
    boardIndex: z.number().int().nullable(),
  })
  .openapi('BoxBuildRequirementFilePlacement');

export type BoxBuildRequirementFilePlacement = z.infer<
  typeof boxbuildRequirementFilePlacementSchema
>;

/**
 * A requirement file in the vendor's list: what the file is and every section that names it.
 * No link here. The list is read when a screen renders and a presigned URL would be dead by the
 * time anyone clicks, so each download still goes through the single-file route.
 */
export const boxbuildRequirementFileSchema = z
  .object({
    documentId: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filesize: z.number().int(),
    uploadedAt: z.string().datetime(),
    // The customer member who uploaded it, by name only; null when that is no longer known.
    uploadedBy: z.object({ name: z.string() }).nullable(),
    // In the form's own order. A file attached to several sections is one entry with all of them.
    placements: z.array(boxbuildRequirementFilePlacementSchema).min(1),
  })
  .openapi('BoxBuildRequirementFile');

export type BoxBuildRequirementFile = z.infer<typeof boxbuildRequirementFileSchema>;

export const boxbuildRequirementFileListSchema = z
  .object({ files: z.array(boxbuildRequirementFileSchema) })
  .openapi('BoxBuildRequirementFileList');

export type BoxBuildRequirementFileList = z.infer<
  typeof boxbuildRequirementFileListSchema
>;
