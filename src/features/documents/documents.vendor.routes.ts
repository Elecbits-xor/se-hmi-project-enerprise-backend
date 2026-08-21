import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { documentsController } from './documents.controller.js';
import { listDocumentsQuerySchema } from './documents.schema.js';

/**
 * Document routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/documents.
 * The mirror of documents.routes.ts, driving the same controller:
 *
 *   GET /        a page of the org's vendor-side documents
 *   GET /:id     one document + a short-lived presigned download URL
 *
 * Its own file rather than the customer router mounted twice, matching how org-invites and
 * relationships split per tree: the tree a router is mounted under is what decides the face
 * it acts on, so the file that declares the mount is where that fact belongs.
 *
 * The face is what makes this safe to have at all. `documents.portal_type` is set from the
 * portal an upload arrived through, and every read is scoped by (org_id, portal_type) — so a
 * two-faced org's vendor side sees only its own KYC papers and certificates here, never the
 * customer side's BOMs, and the customer tree never sees these (docs/14 D6).
 */
export const vendorDocumentsRoutes = Router({ mergeParams: true });

vendorDocumentsRoutes.use(authenticate, loadMembership);

vendorDocumentsRoutes.get(
  '/',
  validateQuery(listDocumentsQuerySchema),
  documentsController.listDocuments,
);
vendorDocumentsRoutes.get('/:id', documentsController.getDocument);
