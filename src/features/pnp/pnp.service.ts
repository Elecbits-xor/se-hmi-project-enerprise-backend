import createError from 'http-errors';
import { presignGetUrl } from '../../shared/s3.js';
import { toPnpFile, toUploadedPnpFile } from './pnp.dto.js';
import type { PnpRepository } from './pnp.repository.js';
import type { PnpFile, UploadedPnpFile } from './pnp.types.js';

/**
 * PNP business logic. Factory function + DI. Both the GET endpoint and the upload
 * pipeline's centroid handler go through here, so every PNP DB write lives in one
 * place.
 */
export const createPnpService = (deps: { repo: PnpRepository }) => {
  const { repo } = deps;

  /**
   * Record a freshly uploaded centroid file (called by the upload handler).
   *
   * `project_id` is deliberately NOT set here: uploads precede project creation, so
   * the file is stored unattached and a later create claims it — the same lifecycle
   * `bom_files` and `gerber_files` have.
   */
  const createFromUpload = async (input: {
    orgId: string;
    membershipId: string;
    filename: string;
    filetype: string;
    location: string;
    key: string;
  }): Promise<UploadedPnpFile> => {
    const record = await repo.insert({
      orgId: input.orgId,
      uploadedByMembershipId: input.membershipId,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
    });
    return toUploadedPnpFile(record);
  };

  const getPnpFile = async (orgId: string, id: string): Promise<PnpFile> => {
    const record = await repo.findById(orgId, id);
    if (!record) throw createError(404, 'Pick & Place file not found');
    return toPnpFile(record, await presignGetUrl(record.filekey));
  };

  /** Remove PNP records for deleted S3 keys (called by the delete pipeline). */
  const removeByKeys = async (orgId: string, keys: string[]): Promise<void> => {
    await repo.deleteByKeys(orgId, keys);
  };

  return { createFromUpload, getPnpFile, removeByKeys };
};

export type PnpService = ReturnType<typeof createPnpService>;
