import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { documentKindController } from './document-kind.controller.js';
import { listActiveDocumentKindsQuerySchema } from './document-kind.schema.js';

/**
 * The organization's side of the document kinds, mounted portal-neutrally at
 * /api/v1/document-kinds.
 *
 *   GET / the kinds in service — the upload picker's options and the Documents filter's
 *
 * Neutral because a kind means the same from either face: a customer's GST certificate and a
 * vendor's are filed under the same one. No permission key: reading the list needs only a
 * signed-in user. The writes are on the platform tree (document-kind.platform.routes.ts).
 */
export const documentKindRoutes = Router();

documentKindRoutes.use(authenticate);

documentKindRoutes.get(
  '/',
  validateQuery(listActiveDocumentKindsQuerySchema),
  documentKindController.listActive,
);
