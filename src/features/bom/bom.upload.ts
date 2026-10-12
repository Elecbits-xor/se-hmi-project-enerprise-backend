import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type { UploadHandler } from '../uploads/upload.types.js';
import { extractBom } from './bom.parser.js';
import { createBomRepository } from './bom.repository.js';
import { createBomService } from './bom.service.js';

/**
 * BOM upload handler for the generic pipeline — a thin adapter over the BOM
 * service (so every BOM DB write goes through the service).
 *
 *  - `process`: parse the file BEFORE upload — validates the format and returns
 *    the extracted BOM (or throws, so a bad file is never stored). The kind of BOM the
 *    upload names decides which columns the sheet must have.
 *  - `persist`: after the file is in S3, hand off to the service to record it.
 */
export const createBomUploadHandler = (db: DbClient): UploadHandler => {
  const service = createBomService({ repo: createBomRepository(db) });

  return {
    process: (file, ctx) => {
      // The controller requires it on every `bom` upload; checked again here so the parser is
      // never run against a guessed kind.
      if (!ctx.bomType) throw createError(400, 'bomType is required for a BOM upload');
      return extractBom(file, ctx.bomType);
    },

    persist: ({ file, ctx, documentId, s3Key, location, data }) =>
      service.createFromUpload({
        id: documentId,
        orgId: ctx.orgId,
        membershipId: ctx.membershipId,
        filename: file.originalName,
        filetype: file.mimeType,
        location,
        key: s3Key,
        extractedBom: data,
      }),

    remove: (keys, ctx) => service.removeByKeys(ctx.orgId, keys),
  };
};
