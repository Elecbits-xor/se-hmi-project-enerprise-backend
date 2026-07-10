import createError from 'http-errors';
import { presignGetUrl } from '../../shared/s3.js';
import { toBomFile, toUploadedBomFile } from './bom.dto.js';
import type { BomRepository } from './bom.repository.js';
import type { BomFile, UploadedBomFile } from './bom.types.js';

/**
 * BOM business logic. Factory function + DI. Both the GET endpoint and the upload
 * pipeline's BOM handler go through here, so every BOM DB write lives in one place.
 */
export const createBomService = (deps: { repo: BomRepository }) => {
  const { repo } = deps;

  /** Record a freshly uploaded BOM file (called by the upload handler). */
  const createFromUpload = async (input: {
    orgId: string;
    membershipId: string;
    filename: string;
    filetype: string;
    location: string;
    key: string;
    extractedBom: unknown;
  }): Promise<UploadedBomFile> => {
    const record = await repo.insert({
      orgId: input.orgId,
      uploadedByMembershipId: input.membershipId,
      filename: input.filename,
      filetype: input.filetype,
      filelocation: input.location,
      filekey: input.key,
      extractedBom: input.extractedBom,
    });
    return toUploadedBomFile(record);
  };

  const getBomFile = async (orgId: string, id: string): Promise<BomFile> => {
    const record = await repo.findById(orgId, id);
    if (!record) throw createError(404, 'BOM file not found');
    return toBomFile(record, await presignGetUrl(record.filekey));
  };

  /** Save the client's edited BOM into `updated_bom`. */
  const updateBom = async (
    orgId: string,
    id: string,
    updatedBom: unknown,
  ): Promise<BomFile> => {
    const record = await repo.updateUpdatedBom(orgId, id, updatedBom);
    if (!record) throw createError(404, 'BOM file not found');
    return toBomFile(record, await presignGetUrl(record.filekey));
  };

  /** Remove BOM records for deleted S3 keys (called by the delete pipeline). */
  const removeByKeys = async (orgId: string, keys: string[]): Promise<void> => {
    await repo.deleteByKeys(orgId, keys);
  };

  return { createFromUpload, getBomFile, updateBom, removeByKeys };
};

export type BomService = ReturnType<typeof createBomService>;
