import type { Request, Response } from 'express';
import createError from 'http-errors';
import { UPLOAD_CONFIGS, isUploadType } from './upload.config.js';
import { runDeletes, runUploads } from './upload.pipeline.js';
import { resolveHandler } from './upload.registry.js';
import type { DeleteFilesInput } from './upload.schema.js';
import type { UploadedFile } from './upload.types.js';

/**
 * Shared body for the customer and platform upload handlers: resolve the `:fileType` config
 * + handler, parse the multipart files multer left on `req.files`, and run the pipeline for
 * the given (already-resolved) org context. The only thing that differs between the two
 * callers is where `orgId` comes from — the caller's membership vs the path — so that's
 * passed in.
 */
const runUploadRequest = async (
  req: Request,
  res: Response,
  ctx: { orgId: string; membershipId: string; userId: string },
): Promise<void> => {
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
    ctx,
  );

  res.status(201).json({ fileType, files: outcomes });
};

/** Shared body for the customer and platform delete handlers: resolve the `:fileType` and
 *  run the batch delete for the given org context (keys outside that org are rejected by the
 *  pipeline). As with upload, only `orgId`'s source differs between the two callers. */
const runDeleteRequest = async (
  req: Request,
  res: Response,
  ctx: { orgId: string; membershipId: string; userId: string },
): Promise<void> => {
  const { fileType } = req.params;
  if (!isUploadType(fileType)) throw createError(404, `Unknown file type: ${fileType}`);

  const { keys }: DeleteFilesInput = req.body;
  await runDeletes(UPLOAD_CONFIGS[fileType], resolveHandler(fileType, req.db), keys, ctx);

  res.status(204).end();
};

/**
 * HTTP layer for uploads. `authenticate` + `loadMembership` ran, and multer has
 * parsed the multipart body into `req.files`. We resolve the config + handler for
 * the `:fileType` and run the shared pipeline; the per-type result is returned.
 */
export const uploadController = {
  upload: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');

    await runUploadRequest(req, res, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },

  /**
   * Platform (god-mode) variant: upload files FOR the customer org named in the path. The
   * route confirmed the caller is platform staff and that the org exists (loadTargetOrg); the
   * files are stored under that customer org but attributed to the acting admin (membership +
   * user), for provenance.
   */
  uploadForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership) throw createError(403, 'No platform membership');

    await runUploadRequest(req, res, {
      orgId: req.params.orgId,
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },

  remove: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');

    await runDeleteRequest(req, res, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },

  /** Platform (god-mode) variant of remove: delete files under the customer org named in the
   *  path (keys outside it are rejected), attributed to the acting admin. */
  removeForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership) throw createError(403, 'No platform membership');

    await runDeleteRequest(req, res, {
      orgId: req.params.orgId,
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },
};
