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
 * Document routes for the VENDOR portal — mounted at /api/v1/vendor/orgs/:orgId/documents.
 * The mirror of documents.routes.ts, driving the same controller:
 *
 *   GET    /                      the org's vendor-side library, or a project's file room
 *   GET    /:id                   one document + a short-lived presigned download URL
 *   GET    /:id/content           the same document's bytes, served inline for in-page viewers
 *   POST   /:id/shares            put it on a project the vendor holds the RFQ for
 *   GET    /:id/shares            who currently has it
 *   DELETE /:id/shares/:shareId   withdraw one grant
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
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  validateQuery(listDocumentsQuerySchema),
  documentsController.listDocuments,
);
vendorDocumentsRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  validateQuery(getDocumentQuerySchema),
  documentsController.getDocument,
);
// The bytes behind the same read, for renderers that cannot use a presigned link (no CORS on
// the bucket). Same permission: a file you may download is a file you may view.
vendorDocumentsRoutes.get(
  '/:id/content',
  checkPermission(PERMISSIONS.DOCUMENT.VIEW),
  documentsController.getDocumentContent,
);

// The audience of a file, not the file itself. Open to any member, like the reads and the
// uploads above it: the vendors reachable here are the ones already on the project's RFQ, so
// sharing introduces no counterparty the org has not already chosen, and requiring an owner
// per file would stall ordinary work. The service still refuses anything else (docs/26 §6.2).
vendorDocumentsRoutes.post(
  '/:id/shares',
  checkPermission(PERMISSIONS.DOCUMENT.SHARE),
  validateBody(createDocumentSharesSchema),
  documentsController.shareDocument,
);
vendorDocumentsRoutes.get(
  '/:id/shares',
  checkPermission(PERMISSIONS.DOCUMENT.SHARE),
  documentsController.listDocumentShares,
);
vendorDocumentsRoutes.delete(
  '/:id/shares/:shareId',
  checkPermission(PERMISSIONS.DOCUMENT.REVOKE_SHARE),
  documentsController.revokeShare,
);
