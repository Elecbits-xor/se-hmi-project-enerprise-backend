import type { Request, Response } from 'express';
import createError from 'http-errors';
import { UPLOAD_CONFIGS, isUploadType } from './upload.config.js';
import { runDeletes, runUploads } from './upload.pipeline.js';
import { resolveHandler } from './upload.registry.js';
import type { DeleteFilesInput } from './upload.schema.js';
import type { UploadedFile } from './upload.types.js';

/**
 * HTTP layer for uploads. `authenticate` + `loadMembership` ran, and multer has
 * parsed the multipart body into `req.files`. We resolve the config + handler for
 * the `:fileType` and run the shared pipeline; the per-type result is returned.
 */
export const uploadController = {
  upload: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');

    const { fileType } = req.params;
    if (!isUploadType(fileType)) throw createError(404, `Unknown file type: ${fileType}`);

    const received = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (received.length === 0) {
      throw createError(400, 'No files uploaded');
    }

    const files: UploadedFile[] = received.map((f) => ({
      originalName: f.originalname,
      mimeType: f.mimetype,
      size: f.size,
      buffer: f.buffer,
    }));

    const outcomes = await runUploads(
      UPLOAD_CONFIGS[fileType],
      resolveHandler(fileType, req.db),
      files,
      {
        orgId: req.membership.orgId,
        membershipId: req.membership.membershipId,
        userId: req.auth.userId,
      },
    );

    res.status(201).json({ fileType, files: outcomes });
  },

  remove: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');

    const { fileType } = req.params;
    if (!isUploadType(fileType)) throw createError(404, `Unknown file type: ${fileType}`);

    const { keys }: DeleteFilesInput = req.body;
    await runDeletes(UPLOAD_CONFIGS[fileType], resolveHandler(fileType, req.db), keys, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });

    res.status(204).end();
  },
};
