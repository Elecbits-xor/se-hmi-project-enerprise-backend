import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { isUploadType, type UploadType } from './upload.config.js';
import { runDeletes, runUploads } from './upload.pipeline.js';
import type { DeleteFilesInput } from './upload.schema.js';
import type { UploadContext, UploadedFile } from './upload.types.js';

// A `kind` is a short label shown to a human, not free-form storage.
export const MAX_KIND_LENGTH = 200;

/**
 * The two optional extras a caller may send alongside the files, as multipart TEXT fields
 * (multer leaves them on `req.body`). They're validated here rather than by `validateBody`
 * because that middleware can't run ahead of multer — the body doesn't exist until the
 * multipart stream is parsed — which is the same reason `:fileType` is checked by hand.
 *
 * Both are read only for the general `document` type. A typed upload is claimed by a later
 * project create and is labelled with its own name, so accepting either here would let a
 * client put a BOM's `documents` row out of step with `bom_files` — the two must agree.
 */
const uploadExtras = (
  req: Request,
  fileType: UploadType,
): Pick<UploadContext, 'projectId' | 'kind'> => {
  if (fileType !== 'document') return {};
  const body = req.body as { projectId?: unknown; kind?: unknown };

  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  if (projectId.length > 0 && !isUuid(projectId)) {
    throw createError(400, 'Invalid project id');
  }

  const kind = typeof body.kind === 'string' ? body.kind.trim() : '';
  if (kind.length > MAX_KIND_LENGTH) {
    throw createError(400, `kind must be ${MAX_KIND_LENGTH} characters or fewer`);
  }

  return {
    projectId: projectId.length > 0 ? projectId : undefined,
    kind: kind.length > 0 ? kind : undefined,
  };
};

/**
 * Shared body for the customer and platform upload handlers: resolve the `:fileType`, parse
 * the multipart files multer left on `req.files`, and run the pipeline for the given
 * (already-resolved) org context. The only thing that differs between the two callers is
 * where `orgId` comes from — the caller's membership vs the path — so that's passed in.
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

  const outcomes = await runUploads(req.db, fileType, files, {
    ...ctx,
    ...uploadExtras(req, fileType),
  });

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
  await runDeletes(req.db, fileType, keys, ctx);

  res.status(204).end();
};

/**
 * HTTP layer for uploads. `authenticate` + `loadMembership` ran, and multer has
 * parsed the multipart body into `req.files`. We resolve the `:fileType` and run the
 * shared pipeline; the per-type result is returned.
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
