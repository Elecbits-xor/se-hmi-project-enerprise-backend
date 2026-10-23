import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { documentKindController } from './document-kind.controller.js';
import {
  createDocumentKindSchema,
  listDocumentKindsQuerySchema,
  updateDocumentKindSchema,
} from './document-kind.schema.js';

/**
 * The platform's side of the document kinds — the only place they are written.
 * Mounted at /api/v1/platform/document-kinds.
 *
 *   GET   /          every kind, withdrawn ones included
 *   POST  /          add a kind; the code is derived from the name
 *   PATCH /:code     correct the help line, or withdraw / restore the kind
 *
 * There is no DELETE, and no rename. Files are filtered by the code, so the code — and the name it
 * is derived from — are frozen; `status: 'disabled'` is how a kind leaves the picker while every
 * file already labelled with it keeps reading the same, from its snapshot.
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformDocumentKindRoutes = Router();

platformDocumentKindRoutes.use(authenticate, loadPlatformMembership);

platformDocumentKindRoutes.get(
  '/',
  validateQuery(listDocumentKindsQuerySchema),
  documentKindController.list,
);

platformDocumentKindRoutes.post(
  '/',
  validateBody(createDocumentKindSchema),
  documentKindController.create,
);

platformDocumentKindRoutes.patch(
  '/:code',
  validateBody(updateDocumentKindSchema),
  documentKindController.update,
);
