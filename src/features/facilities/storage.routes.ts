import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { loadMembership } from '../../middleware/authorize.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { storageController } from './storage.controller.js';
import {
  createAisleSchema,
  createBinSchema,
  createRackSchema,
  createShelfSchema,
  createZoneSchema,
  listAislesQuerySchema,
  listBinsQuerySchema,
  listRacksQuerySchema,
  listShelvesQuerySchema,
  listZonesQuerySchema,
  updateAisleSchema,
  updateBinSchema,
  updateRackSchema,
  updateShelfSchema,
  updateZoneSchema,
} from './storage.schema.js';

/**
 * Storage-grid routes (mounted at /{portal}/orgs/:orgId/storage).
 *
 * The same four verbs at each of the five levels inside a warehouse:
 *
 *   POST  /zones    /aisles    /racks    /shelves    /bins      create
 *   GET   /zones    /aisles    /racks    /shelves    /bins      list, filtered by warehouse,
 *                                                              ancestor, status and name
 *   GET   /zones/:id  …                                         one location
 *   PATCH /zones/:id  …                                         edit, re-parent, retire
 *
 * Part of the facilities module rather than a feature of its own: a bin is the bottom of the
 * same geography a plant is the top of, and splitting them would put one hierarchy behind two
 * sets of permissions.
 *
 * Mounted on BOTH the customer and vendor trees for the reason facilities is — a warehouse's
 * insides do not change depending on which face of the org is looking at them, and nothing
 * below reads `req.portalType`.
 *
 * There is no DELETE anywhere, and no level owns a route for detaching children. Stock
 * movements name the bin they went to forever, so `status: 'disabled'` is how a location leaves
 * service; retiring it stops anything new being stored there and leaves what happened intact.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the org
 * in the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const storageRoutes = Router({ mergeParams: true });

storageRoutes.use(authenticate, loadMembership);

storageRoutes.post(
  '/zones',
  validateBody(createZoneSchema),
  storageController.createZone,
);

storageRoutes.get(
  '/zones',
  validateQuery(listZonesQuerySchema),
  storageController.listZones,
);

storageRoutes.get('/zones/:id', storageController.getZone);

storageRoutes.patch(
  '/zones/:id',
  validateBody(updateZoneSchema),
  storageController.updateZone,
);

storageRoutes.post(
  '/aisles',
  validateBody(createAisleSchema),
  storageController.createAisle,
);

storageRoutes.get(
  '/aisles',
  validateQuery(listAislesQuerySchema),
  storageController.listAisles,
);

storageRoutes.get('/aisles/:id', storageController.getAisle);

storageRoutes.patch(
  '/aisles/:id',
  validateBody(updateAisleSchema),
  storageController.updateAisle,
);

storageRoutes.post(
  '/racks',
  validateBody(createRackSchema),
  storageController.createRack,
);

storageRoutes.get(
  '/racks',
  validateQuery(listRacksQuerySchema),
  storageController.listRacks,
);

storageRoutes.get('/racks/:id', storageController.getRack);

storageRoutes.patch(
  '/racks/:id',
  validateBody(updateRackSchema),
  storageController.updateRack,
);

storageRoutes.post(
  '/shelves',
  validateBody(createShelfSchema),
  storageController.createShelf,
);

storageRoutes.get(
  '/shelves',
  validateQuery(listShelvesQuerySchema),
  storageController.listShelves,
);

storageRoutes.get('/shelves/:id', storageController.getShelf);

storageRoutes.patch(
  '/shelves/:id',
  validateBody(updateShelfSchema),
  storageController.updateShelf,
);

storageRoutes.post('/bins', validateBody(createBinSchema), storageController.createBin);

storageRoutes.get(
  '/bins',
  validateQuery(listBinsQuerySchema),
  storageController.listBins,
);

storageRoutes.get('/bins/:id', storageController.getBin);

storageRoutes.patch(
  '/bins/:id',
  validateBody(updateBinSchema),
  storageController.updateBin,
);
