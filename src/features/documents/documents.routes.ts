import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { documentsController } from './documents.controller.js';
import {
  createDocumentSharesSchema,
  getDocumentQuerySchema,
  listDocumentsQuerySchema,
} from './documents.schema.js';

/**
 * Document routes (mounted at /api/v1/customer/orgs/:orgId/documents). Any member of the org
 * curates its files:
 *
 *   GET    /                      the org's library, or a project's file room with ?projectId
 *   GET    /:id                   one document + a short-lived presigned download URL
 *   GET    /:id/content           the same document's bytes, served inline for in-page viewers
 *   POST   /:id/shares            put it on a project for one or more orgs
 *   GET    /:id/shares            who currently has it
 *   DELETE /:id/shares/:shareId   withdraw one grant
 *
 * The bytes are still read-only here. Uploading goes through the shared pipeline at
 * POST /uploads/document, which stores the object and writes the row in one step — and sets
 * the kind — so there is no PATCH. Deleting is DELETE /uploads/:fileType with the file's
 * `filekey`: one door for every type, and it runs the owning feature's cleanup, which a
 * delete from here would bypass.
 *
 * What IS writable is the file's audience. A document no longer carries a project of its
 * own; a `document_shares` row does, one per org that may see it, which is what lets a
 * vendor or platform put files on a customer's project at all (docs/26).
 *
 * Open to any member, matching the generic upload routes.
 */
export const documentsRoutes = Router({ mergeParams: true });

documentsRoutes.use(authenticate, loadMembership);

documentsRoutes.get(
  '/',
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  validateQuery(listDocumentsQuerySchema),
  documentsController.listDocuments,
);
documentsRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  validateQuery(getDocumentQuerySchema),
  documentsController.getDocument,
);
// The bytes behind the same read, for renderers that cannot use a presigned link (no CORS on
// the bucket). Same permission: a file you may download is a file you may view.
documentsRoutes.get(
  '/:id/content',
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  documentsController.getDocumentContent,
);

// The audience of a file, not the file itself. Open to any member, like the reads and the
// uploads above it: the vendors reachable here are the ones already on the project's RFQ, so
// sharing introduces no counterparty the org has not already chosen, and requiring an owner
// per file would stall ordinary work. The service still refuses anything else (docs/26 §6.2).
documentsRoutes.post(
  '/:id/shares',
  checkPermission(PERMISSIONS.DOCUMENT.SHARE),
  validateBody(createDocumentSharesSchema),
  documentsController.shareDocument,
);
documentsRoutes.get(
  '/:id/shares',
  checkPermission(PERMISSIONS.DOCUMENT.SHARE),
  documentsController.listDocumentShares,
);
documentsRoutes.delete(
  '/:id/shares/:shareId',
  checkPermission(PERMISSIONS.DOCUMENT.REVOKE_SHARE),
  documentsController.revokeShare,
);
