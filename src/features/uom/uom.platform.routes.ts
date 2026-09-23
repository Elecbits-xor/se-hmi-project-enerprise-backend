import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadPlatformMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { uomController } from './uom.controller.js';
import { createUomSchema, listUomsQuerySchema, updateUomSchema } from './uom.schema.js';

/**
 * The platform's side of the UOM list — the only place it is written.
 * Mounted at /api/v1/platform/uoms.
 *
 *   GET   /          every unit, disabled included
 *   POST  /          create a unit; the code is derived from the name
 *   PATCH /:code     edit a unit, including disabling and re-enabling it
 *
 * Reviewing an organization's request for a new unit is not here: one queue serves both platform
 * catalogues, at /api/v1/platform/catalogue-requests (features/catalogue-requests).
 *
 * There is no DELETE. Every order line, receipt and stock figure that names a unit has to keep
 * resolving, so `status: 'disabled'` is how a unit leaves the picker.
 *
 * A unit is addressed by its CODE, not its uuid: the code is what a person reads off the screen
 * (`uom-nos`), so it is the identifier a client already has in hand.
 *
 * Cross-org by nature (no `:orgId`), so the gate is loadPlatformMembership — holding a platform
 * membership IS the capability, and `checkPermission` never appears on this tree.
 */
export const platformUomRoutes = Router();

platformUomRoutes.use(authenticate, loadPlatformMembership);

platformUomRoutes.get('/', validateQuery(listUomsQuerySchema), uomController.list);

platformUomRoutes.post('/', validateBody(createUomSchema), uomController.create);

platformUomRoutes.patch('/:code', validateBody(updateUomSchema), uomController.update);
