import createError from 'http-errors';
import { presignGetUrl } from '../../shared/s3.js';
import { toGerberFile, toUploadedGerberFile } from './gerber.dto.js';
import type { GerberRepository } from './gerber.repository.js';
import type { GerberFile, UploadedGerberFile } from './gerber.types.js';

/**
 * Gerber business logic. Factory function + DI. Both the GET endpoint and the
 * upload pipeline's Gerber handler go through here, so every Gerber DB write lives
 * in one place.
 */
export const createGerberService = (deps: { repo: GerberRepository }) => {
  const { repo } = deps;

  /**
   * Record a freshly uploaded Gerber archive (called by the upload handler).
   *
   * `project_id` is deliberately NOT set here: uploads precede project creation,
   * so the file is stored unattached and a later create claims it — the same
   * lifecycle `bom_files` has. Because the link is to the `projects` supertype,
   * whichever project kind claims it (fabrication, assembly, box build) uses the
   * same column.
   */
  const createFromUpload = async (input: {
    // The `documents` row's id, reused as this table's primary key — one file, one
    // identity. Minted by the pipeline, never here.
    id: string;
    orgId: string;
    membershipId: string | null;
    filename: string;
    filetype: string;
    location: string;
    key: string;
    // The external parser's output for this archive, produced by the upload handler's
    // `process` hook before the file was stored. `unknown` because it arrives from the
    // pipeline's untyped `data` channel and is stored as-is (see `GerberExtraction`).
    extractedGerber: unknown;
  }): Promise<UploadedGerberFile> => {
    const record = await repo.insert({
      id: input.id,
      orgId: input.orgId,
      uploadedByMembershipId: input.membershipId,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
      extractedGerber: input.extractedGerber,
    });
    return toUploadedGerberFile(record);
  };

  const getGerberFile = async (orgId: string, id: string): Promise<GerberFile> => {
    const record = await repo.findById(orgId, id);
    if (!record) throw createError(404, 'Gerber file not found');
    return toGerberFile(record, await presignGetUrl(record.filekey));
  };

  /** Remove Gerber records for deleted S3 keys (called by the delete pipeline). */
  const removeByKeys = async (orgId: string, keys: string[]): Promise<void> => {
    await repo.deleteByKeys(orgId, keys);
  };

  return { createFromUpload, getGerberFile, removeByKeys };
};

export type GerberService = ReturnType<typeof createGerberService>;
