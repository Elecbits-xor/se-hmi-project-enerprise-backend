import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { mslController } from './msl.controller.js';
import { listActiveMslLevelsQuerySchema } from './msl.schema.js';

/**
 * The organization's side of the MSL list, mounted portal-neutrally at /api/v1/msl-levels.
 *
 *   GET / the levels in service, with their floor life
 *
 * Neutral because a moisture sensitivity level is the same fact from either face — the vendor who
 * ships the reel and the customer who bakes it read the same row. No permission key: reading a
 * published standard needs only a signed-in user.
 *
 * Read-only, and there is no request flow either: unlike a unit or a packaging, the set is defined
 * by J-STD-020 rather than by anyone's vocabulary, so an organization has nothing to ask for. The
 * writes are on the platform tree (msl.platform.routes.ts).
 */
export const mslRoutes = Router();

mslRoutes.use(authenticate);

mslRoutes.get(
  '/',
  validateQuery(listActiveMslLevelsQuerySchema),
  mslController.listActive,
);
