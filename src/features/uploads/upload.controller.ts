import type { Request, Response } from 'express';
import createError from 'http-errors';
import { DEFAULT_DOCUMENT_KIND, type OrgFace } from '../../shared/constants/constants.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import {
  createDocumentKindRepository,
  createDocumentKindService,
  toDocumentKindSnapshot,
} from '../document-kind/index.js';
import { isUploadType, type UploadType } from './upload.config.js';
import { runDeletes, runUploads } from './upload.pipeline.js';
import {
  orgFaceSchema,
  uploadBomTypeSchema,
  type DeleteFilesInput,
} from './upload.schema.js';
import type { DeleteContext, UploadContext, UploadedFile } from './upload.types.js';
import { creatorMembershipId } from '../../middleware/authorize.js';

/**
 * The face a god-mode UPLOAD is filed under, read from the request.
 *
 * Required, with no default: a new file has no row yet, so nothing in the request implies a
 * face, and guessing is how a vendor's KYC paper silently lands on the customer side where
 * the vendor can never see it. `portalOf(req)` is no help — it returns 'platform', which is
 * not a home for a file.
 *
 * Deletes need none of this: `filekey` is unique, so the keys already name the rows.
 *
 * Sent as a multipart TEXT field (multer leaves it on `req.body`), so it's checked by hand
 * for the same reason `:fileType` is — `validateBody` would run before the multipart stream
 * is parsed.
 */
const targetFace = (req: Request): OrgFace => {
  const parsed = orgFaceSchema.safeParse(
    (req.body as { portalType?: unknown })?.portalType,
  );
  if (!parsed.success) {
    throw createError(400, "portalType is required and must be 'customer' or 'vendor'");
  }
  return parsed.data;
};

/**
 * The two optional extras a caller may send alongside the files, as multipart TEXT fields
 * (multer leaves them on `req.body`). They're validated here rather than by `validateBody`
 * because that middleware can't run ahead of multer — the body doesn't exist until the
 * multipart stream is parsed — which is the same reason `:fileType` is checked by hand.
 *
 * Both are read only for the general `document` type. A typed upload is claimed by a later
 * project create and is labelled with its own type, so accepting either here would let a
 * client put a BOM's `documents` row out of step with `bom_files` — the two must agree.
 *
 * `kindId` is a document kind's id, frozen onto the row as its snapshot. An unknown or withdrawn
 * one is a 400 before anything is stored. Left out, the file is Other — looked up rather than
 * resolved, so a list that lost its Other row still takes the upload.
 */
const uploadExtras = async (
  req: Request,
  fileType: UploadType,
): Promise<Pick<UploadContext, 'projectId' | 'kindSnapshot'>> => {
  if (fileType !== 'document') return {};
  const body = req.body as { projectId?: unknown; kindId?: unknown };

  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  if (projectId.length > 0 && !isUuid(projectId)) {
    throw createError(400, 'Invalid project id');
  }

  const kindId = typeof body.kindId === 'string' ? body.kindId.trim() : '';
  const kinds = createDocumentKindService({ repo: createDocumentKindRepository(req.db) });
  const kind = kindId
    ? await kinds.resolveUsable(kindId)
    : await kinds.findActive(DEFAULT_DOCUMENT_KIND);

  return {
    projectId: projectId.length > 0 ? projectId : undefined,
    kindSnapshot: kind ? toDocumentKindSnapshot(kind) : undefined,
  };
};

/**
 * The `bomType` a `bom` upload must carry, as a multipart TEXT field — checked by hand for the
 * same reason as the extras above. Required for `bom`: the kind of BOM decides how the sheet is
 * read, so a BOM with none is a 400 rather than a guess. Must be one of BOM_TYPES. Ignored for
 * every other file type, which has no BOM to describe.
 */
const uploadBomType = (
  req: Request,
  fileType: UploadType,
): Pick<UploadContext, 'bomType'> => {
  if (fileType !== 'bom') return {};
  const parsed = uploadBomTypeSchema.safeParse(
    (req.body as { bomType?: unknown })?.bomType,
  );
  if (!parsed.success) {
    throw createError(
      400,
      "Bom Type is required for a BOM upload and must be 'electrical', 'mechanical' or 'other'",
    );
  }
  return { bomType: parsed.data };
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
  ctx: Omit<UploadContext, 'projectId' | 'kindSnapshot' | 'bomType'>,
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
    ...(await uploadExtras(req, fileType)),
    ...uploadBomType(req, fileType),
  });

  res.status(201).json({ fileType, files: outcomes });
};

/** Shared body for the customer and platform delete handlers: resolve the `:fileType` and
 *  run the batch delete for the given org context (keys outside that org are rejected by the
 *  pipeline). As with upload, only `orgId`'s source differs between the two callers. */
const runDeleteRequest = async (
  req: Request,
  res: Response,
  ctx: DeleteContext,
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
      // The face the membership was resolved on, so a caller files under the side of their
      // company they actually came through — never the other one.
      portalType: req.membership.portalType,
      membershipId: creatorMembershipId(req),
      userId: req.auth.userId,
    });
  },

  /**
   * Platform (god-mode) variant: upload files FOR the org named in the path, on the face
   * named in the body. The route confirmed the caller is platform staff and that the org
   * exists (loadTargetOrg); the files are stored under that org and face but attributed to
   * the acting admin (membership + user), for provenance.
   */
  uploadForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership) throw createError(403, 'No platform membership');

    await runUploadRequest(req, res, {
      orgId: req.params.orgId,
      portalType: targetFace(req),
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },

  remove: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership)
      throw createError(403, 'No organization membership');

    await runDeleteRequest(req, res, {
      orgId: req.membership.orgId,
      portalType: req.membership.portalType,
      membershipId: creatorMembershipId(req),
      userId: req.auth.userId,
    });
  },

  /** Platform (god-mode) variant of remove: delete files under the org and face named in the
   *  request (keys outside the org are rejected), attributed to the acting admin. */
  removeForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth || !req.membership) throw createError(403, 'No platform membership');

    await runDeleteRequest(req, res, {
      orgId: req.params.orgId,
      // No face: staff may remove from either side, and the keys are already exact.
      membershipId: req.membership.membershipId,
      userId: req.auth.userId,
    });
  },
};
