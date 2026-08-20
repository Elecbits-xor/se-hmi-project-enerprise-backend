import type { DbClient } from '../../db/client.js';
import type { UploadHandler } from '../uploads/upload.types.js';
import { createGerberRepository } from './gerber.repository.js';
import { createGerberService } from './gerber.service.js';

/**
 * Gerber upload handler for the generic pipeline — a thin adapter over the Gerber
 * service (so every Gerber DB write goes through the service).
 *
 * There is no `process` hook: nothing here opens the archive. Validation is
 * extension + MIME + size, which the pipeline already does from the config, and
 * the file goes to the fab vendor as-is. If fab-side parsing ever lands (layer
 * count, board size, finish) it belongs in a `process` hook, so a bad archive is
 * rejected before anything is stored.
 */
export const createGerberUploadHandler = (db: DbClient): UploadHandler => {
  const service = createGerberService({ repo: createGerberRepository(db) });

  return {
    persist: ({ file, ctx, documentId, s3Key, location }) =>
      service.createFromUpload({
        id: documentId,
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
