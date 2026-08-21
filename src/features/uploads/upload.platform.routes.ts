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
 *   POST   /:fileType   multipart "files" + portalType -> 201 UploadResponse
 *   DELETE /:fileType   { keys }  batch-delete by S3 key
 *
 * The god-mode counterpart of the customer and vendor uploads: same pipeline and handlers,
 * but access is by platform membership and the files belong to the org named in the path.
 *
 * The UPLOAD requires `portalType` — which side of that org the file belongs to. The other
 * trees take the face from the tree itself; staff hold neither, so on a create it has to be
 * stated, and the caller who picked the org is the one who knows. The DELETE does not: keys
 * are unique, so they already name the rows, and asking for a face there would only be a way
 * to get it wrong. `mergeParams` so `:orgId` reaches the controller.
 */
export const platformUploadRoutes = Router({ mergeParams: true });

platformUploadRoutes.use(authenticate, loadPlatformMembership, loadTargetOrg);

platformUploadRoutes.post('/:fileType', receiveFiles, uploadController.uploadForOrg);
platformUploadRoutes.delete(
  '/:fileType',
  validateBody(deleteFilesSchema),
  uploadController.removeForOrg,
);
