import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { packagingController } from './packaging.controller.js';
import {
  createPackagingSchema,
  listPackagingsQuerySchema,
  updatePackagingSchema,
} from './packaging.schema.js';

/**
 * The platform's side of the packaging list — the only place it is written.
 * Mounted at /api/v1/platform/packagings.
 *
 *   GET   /          every form, disabled included
 *   POST  /          create a form; the code and symbol are derived from the name
 *   PATCH /:code     edit a form, including disabling and re-enabling it
 *
 * There is no DELETE. A receipt from last March names the form its goods arrived in, so
 * `status: 'disabled'` is how a form leaves the picker.
 *
 * A form is addressed by its CODE, not its uuid: the code is what a person reads off the screen
 * (`pkg-reel`), so it is the identifier a client already has in hand.
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformPackagingRoutes = Router();

platformPackagingRoutes.use(authenticate, loadPlatformMembership);

platformPackagingRoutes.get(
  '/',
  validateQuery(listPackagingsQuerySchema),
  packagingController.list,
);

platformPackagingRoutes.post(
  '/',
  validateBody(createPackagingSchema),
  packagingController.create,
);

platformPackagingRoutes.patch(
  '/:code',
  validateBody(updatePackagingSchema),
  packagingController.update,
);
