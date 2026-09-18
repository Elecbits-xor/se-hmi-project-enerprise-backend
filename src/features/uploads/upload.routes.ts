import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { receiveFiles } from '../../middleware/fileUpload.js';
import { validateBody } from '../../middleware/validateBody.js';
import { uploadController } from './upload.controller.js';
import { deleteFilesSchema } from './upload.schema.js';

/**
 * Upload routes (mounted at /api/v1/customer/orgs/:orgId/uploads). A member of the org
 * uploads one or more files of a given type:
 *
 *   POST /:fileType   multipart field "files" (one or many)  -> 201 UploadResponse
 *
 * `receiveFiles` (multer) parses the files into memory; the controller resolves
 * the type's config + handler and runs the shared pipeline.
 */
export const uploadRoutes = Router({ mergeParams: true });
uploadRoutes.use(authenticate, loadMembership);
uploadRoutes.post(
  '/:fileType',
  checkPermission(PERMISSIONS.UPLOAD.UPLOAD),
  receiveFiles,
  uploadController.upload,
);
uploadRoutes.delete(
  '/:fileType',
  checkPermission(PERMISSIONS.UPLOAD.DELETE),
  validateBody(deleteFilesSchema),
  uploadController.remove,
);
