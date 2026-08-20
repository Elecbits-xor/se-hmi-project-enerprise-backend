import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { documentsController } from './documents.controller.js';
import { listDocumentsQuerySchema } from './documents.schema.js';

/**
 * Document routes (mounted at /api/v1/customer/orgs/:orgId/documents). Any member of the org
 * curates its files:
 *
 *   GET /        a page of the org's documents (project / kind / search filters)
 *   GET /:id     one document + a short-lived presigned download URL
 *
 * Read-only, deliberately. Uploading goes through the shared pipeline at
 * POST /uploads/document, which stores the bytes and writes the row in one step — and that
 * is also where a document's project and kind are set, so there is no PATCH. Deleting is
 * DELETE /uploads/:fileType with the file's `filekey`: one door for every type, and it runs
 * the owning feature's cleanup, which a delete from here would bypass.
 *
 * Reading is open to any member, matching the generic upload routes.
 */
export const documentsRoutes = Router({ mergeParams: true });

documentsRoutes.use(authenticate, loadMembership);

documentsRoutes.get(
  '/',
  validateQuery(listDocumentsQuerySchema),
  documentsController.listDocuments,
);
documentsRoutes.get('/:id', documentsController.getDocument);
