import { Router } from 'express';
import { checkPermission } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { ncrReturnNoteController } from './ncr.return-note.controller.js';
import {
  createVendorReturnNoteSchema,
  listEligibleNcrsQuerySchema,
  listVendorReturnNotesQuerySchema,
} from './ncr.return-note.schema.js';

/**
 * Vendor return note routes — mounted inside the NCR router at
 * /api/v1/customer/orgs/:orgId/ncrs/return-notes, because a note only exists for NCRs.
 *
 *   GET    /                 list the org's return and replacement notes
 *   GET    /eligible-ncrs    NCRs with an approved return-to-vendor disposition, not on a note yet
 *   POST   /                 issue a note for one or more of those NCRs
 *   GET    /:id              one note with its lines, as the printed page shows them
 *
 * Authentication and the membership are loaded by the NCR router before it hands over.
 */
export const ncrReturnNoteRoutes = Router({ mergeParams: true });

ncrReturnNoteRoutes.get(
  '/',
  checkPermission(PERMISSIONS.VENDOR_RETURN_NOTE.VIEW),
  validateQuery(listVendorReturnNotesQuerySchema),
  ncrReturnNoteController.listNotes,
);
// Registered ahead of `/:id` so the literal path is not swallowed by the UUID route.
ncrReturnNoteRoutes.get(
  '/eligible-ncrs',
  checkPermission(PERMISSIONS.VENDOR_RETURN_NOTE.CREATE),
  validateQuery(listEligibleNcrsQuerySchema),
  ncrReturnNoteController.listEligibleNcrs,
);
ncrReturnNoteRoutes.post(
  '/',
  checkPermission(PERMISSIONS.VENDOR_RETURN_NOTE.CREATE),
  validateBody(createVendorReturnNoteSchema),
  ncrReturnNoteController.createNote,
);
ncrReturnNoteRoutes.get(
  '/:id',
  checkPermission(PERMISSIONS.VENDOR_RETURN_NOTE.VIEW),
  ncrReturnNoteController.getNote,
);
