import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { mslController } from './msl.controller.js';
import {
  createMslLevelSchema,
  listMslLevelsQuerySchema,
  updateMslLevelSchema,
} from './msl.schema.js';

/**
 * The platform's side of the MSL list — the only place it is written.
 * Mounted at /api/v1/platform/msl-levels.
 *
 *   GET   /          every level, withdrawn ones included
 *   POST  /          add a level; the code is derived from the name
 *   PATCH /:code     correct the floor life or the help line, or withdraw the level
 *
 * There is no DELETE, and no rename. A component classified at a level resolves through its code,
 * so the code — and the name it is derived from — are frozen; `status: 'disabled'` is how a level
 * leaves the picker while every existing classification keeps reading.
 *
 * Adding one should be rare: the set comes from J-STD-020 and ships in the seed.
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformMslRoutes = Router();

platformMslRoutes.use(authenticate, loadPlatformMembership);

platformMslRoutes.get('/', validateQuery(listMslLevelsQuerySchema), mslController.list);

platformMslRoutes.post('/', validateBody(createMslLevelSchema), mslController.create);

platformMslRoutes.patch(
  '/:code',
  validateBody(updateMslLevelSchema),
  mslController.update,
);
