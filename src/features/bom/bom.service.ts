import createError from 'http-errors';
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
    return {
      id: record.id,
      filename: record.filename,
      key: record.filekey,
      location: record.filelocation,
    };
  };

  const getBomFile = async (orgId: string, id: string): Promise<BomFile> => {
    const record = await repo.findById(orgId, id);
    if (!record) throw createError(404, 'BOM file not found');
    return {
      id: record.id,
      orgId: record.orgId,
      filename: record.filename,
      filetype: record.filetype,
      filelocation: record.filelocation,
      filekey: record.filekey,
      extractedBom: record.extractedBom,
      updatedBom: record.updatedBom,
      createdAt: record.createdAt.toISOString(),
    };
  };

  /** Remove BOM records for deleted S3 keys (called by the delete pipeline). */
  const removeByKeys = async (orgId: string, keys: string[]): Promise<void> => {
    await repo.deleteByKeys(orgId, keys);
  };

  return { createFromUpload, getBomFile, removeByKeys };
};

export type BomService = ReturnType<typeof createBomService>;
