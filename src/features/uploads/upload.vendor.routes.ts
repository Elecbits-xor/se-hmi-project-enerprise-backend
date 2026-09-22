import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { receiveFiles } from '../../middleware/fileUpload.js';
import { validateBody } from '../../middleware/validateBody.js';
import { uploadController } from './upload.controller.js';
import { deleteFilesSchema } from './upload.schema.js';

/**
 * Upload routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/uploads.
 * The mirror of upload.routes.ts, driving the same controller:
 *
 *   POST   /:fileType   multipart field "files" (one or many) -> 201 UploadResponse
 *   DELETE /:fileType   { keys }  batch-delete by S3 key
 *
 * Its own file rather than the customer router mounted twice: the tree a router is mounted
 * under decides the face every upload is filed under, so the file that declares the mount is
 * where that belongs — the same split upload.platform.routes.ts already uses.
 *
 * A vendor uploads its own papers here — KYC certificates, the documents its profile
 * references. `documents.portal_type` records the vendor face, so these never appear on the
 * customer tree of the same org, and the delete path is bounded by that face too: passing a
 * customer-side key matches no row.
 *
 * `:fileType` is still the shared set, so `bom` / `gerber` / `pnp` are reachable here. They
 * are not useful to a vendor — their read routes are customer-only — but nothing stops one
 * being uploaded. Narrow this to `document` if that ever matters.
 */
export const vendorUploadRoutes = Router({ mergeParams: true });

vendorUploadRoutes.use(authenticate, loadMembership);

vendorUploadRoutes.post(
  '/:fileType',
  checkPermission(PERMISSIONS.UPLOAD.UPLOAD),
  receiveFiles,
  uploadController.upload,
);
vendorUploadRoutes.delete(
  '/:fileType',
  checkPermission(PERMISSIONS.UPLOAD.DELETE),
  validateBody(deleteFilesSchema),
  uploadController.remove,
);
