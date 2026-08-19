import type { DbClient } from '../../db/client.js';
import type { UploadHandler } from '../uploads/upload.types.js';
import { extractPnp } from './pnp.parser.js';
import { createPnpRepository } from './pnp.repository.js';
import { createPnpService } from './pnp.service.js';

/**
 * PNP upload handler for the generic pipeline — a thin adapter over the PNP service
 * (so every PNP DB write goes through the service).
 *
 *  - `process`: parse the centroid BEFORE upload — validates the format (finds the
 *    designator / center X / center Y / rotation / layer columns) and returns the
 *    extracted placements, or throws a `422` so a bad file is rejected before the S3 put.
 *  - `persist`: after the file is in S3, record its metadata plus the extracted placements
 *    (`extracted_pnp`), the same contract `bom_files.extracted_bom` has.
 */
export const createPnpUploadHandler = (db: DbClient): UploadHandler => {
  const service = createPnpService({ repo: createPnpRepository(db) });

  return {
    process: (file) => extractPnp(file),

    persist: ({ file, ctx, documentId, s3Key, location, data }) =>
      service.createFromUpload({
        id: documentId,
        orgId: ctx.orgId,
        membershipId: ctx.membershipId,
        filename: file.originalName,
        filetype: file.mimeType,
        location,
        key: s3Key,
        extractedPnp: data,
      }),

    remove: (keys, ctx) => service.removeByKeys(ctx.orgId, keys),
  };
};
