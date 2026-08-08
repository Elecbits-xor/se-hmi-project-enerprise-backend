import type { DbClient } from '../../db/client.js';
import type { UploadHandler } from '../uploads/upload.types.js';
import { createPnpRepository } from './pnp.repository.js';
import { createPnpService } from './pnp.service.js';

/**
 * PNP upload handler for the generic pipeline — a thin adapter over the PNP service
 * (so every PNP DB write goes through the service).
 *
 * No `process` hook yet: the centroid is stored, not read. When the parser lands it
 * goes here, so a file whose designator/MPN columns can't be found is rejected with
 * a `422` BEFORE the S3 put and nothing is stored — the same contract the BOM
 * parser has.
 */
export const createPnpUploadHandler = (db: DbClient): UploadHandler => {
  const service = createPnpService({ repo: createPnpRepository(db) });

  return {
    persist: ({ file, ctx, s3Key, location }) =>
      service.createFromUpload({
        orgId: ctx.orgId,
        membershipId: ctx.membershipId,
        filename: file.originalName,
        filetype: file.mimeType,
        location,
        key: s3Key,
      }),

    remove: (keys, ctx) => service.removeByKeys(ctx.orgId, keys),
  };
};
