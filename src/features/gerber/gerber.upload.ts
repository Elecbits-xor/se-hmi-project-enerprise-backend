import type { DbClient } from '../../db/client.js';
import type { UploadHandler } from '../uploads/upload.types.js';
import { extractGerber } from './gerber.parser.js';
import { createGerberRepository } from './gerber.repository.js';
import { createGerberService } from './gerber.service.js';

/**
 * Gerber upload handler for the generic pipeline — a thin adapter over the Gerber
 * service (so every Gerber DB write goes through the service).
 *
 *  - `process`: send the archive to the external Gerber parser BEFORE upload and pass its
 *    board spec on to `persist`.
 *  - `persist`: after the file is in S3, record its metadata plus that parse
 *    (`extracted_gerber`), the same contract `bom_files.extracted_bom` has.
 *
 * Unlike the BOM and P&P handlers, `process` here can never reject the upload:
 * `extractGerber` swallows every failure and returns nothing, so a parser that is
 * unconfigured, down, or unhappy with the archive leaves `extracted_gerber` null instead
 * of costing the customer their file. The bytes are what the fab vendor actually needs —
 * the parse is derived data we can backfill. It mirrors the fab quote, which records
 * `credentials_missing` instead of failing the project when a vendor's keys are absent.
 */
export const createGerberUploadHandler = (db: DbClient): UploadHandler => {
  const service = createGerberService({ repo: createGerberRepository(db) });

  return {
    process: (file) => extractGerber(file),

    persist: ({ file, ctx, documentId, s3Key, location, data }) =>
      service.createFromUpload({
        id: documentId,
        orgId: ctx.orgId,
        membershipId: ctx.membershipId,
        filename: file.originalName,
        filetype: file.mimeType,
        location,
        key: s3Key,
        extractedGerber: data,
      }),

    remove: (keys, ctx) => service.removeByKeys(ctx.orgId, keys),
  };
};
