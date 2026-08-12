import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership, loadTargetOrg } from '../../middleware/authorize.js';
import { receiveFiles } from '../../middleware/fileUpload.js';
import { validateBody } from '../../middleware/validateBody.js';
import { uploadController } from './upload.controller.js';
import { deleteFilesSchema } from './upload.schema.js';

/**
 * Upload routes for the PLATFORM portal — mounted at
 * /api/v1/platform/organizations/:orgId/uploads.
 *
 *   POST   /:fileType   multipart field "files" -> 201 UploadResponse (for the path's org)
 *   DELETE /:fileType   { keys }  batch-delete files by S3 key (for the path's org)
 *
 * The god-mode counterpart of the customer uploads: same pipeline/handlers, but access is by
 * platform membership and the files belong to the org named in the path (e.g. an admin
 * uploading/removing a BOM for a customer). `mergeParams` so `:orgId` reaches the controller.
 */
export const platformUploadRoutes = Router({ mergeParams: true });

platformUploadRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformUploadRoutes.post('/:fileType', receiveFiles, uploadController.uploadForOrg);
platformUploadRoutes.delete(
  '/:fileType',
  validateBody(deleteFilesSchema),
  uploadController.removeForOrg,
);
