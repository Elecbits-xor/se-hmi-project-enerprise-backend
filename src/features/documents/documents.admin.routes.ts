import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadFaceMemberships } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { adminDocumentsController } from './documents.admin.controller.js';
import { listAdminDocumentsQuerySchema } from './documents.admin.schema.js';

/**
 * Document routes for the ADMIN console — mounted at /api/v1/admin/orgs/:orgId/documents.
 *
 *   GET /   the org's files on both faces as one list (`side` narrows to one)
 *
 * List only. Downloading and uploading stay on the customer and vendor trees: a file belongs to
 * one face, and each row says which (`side`), so the console sends those to that face's route.
 *
 * Each face is gated on its own `document:view`, so the list reaches nothing the two portal
 * trees would not already hand the same session.
 */
export const adminDocumentsRoutes = Router({ mergeParams: true });

adminDocumentsRoutes.get(
  '/',
  authenticate,
  loadFaceMemberships(PERMISSIONS.DOCUMENT.VIEW),
  validateQuery(listAdminDocumentsQuerySchema),
  adminDocumentsController.listDocuments,
);
