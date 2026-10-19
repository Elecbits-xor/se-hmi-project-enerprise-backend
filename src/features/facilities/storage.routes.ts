import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { storageRulesController } from './storage-rules.controller.js';
import {
  listStorageRulesQuerySchema,
  putawaySuggestionsQuerySchema,
  setStorageRulesSchema,
} from './storage-rules.schema.js';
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
 *   GET   /category-rules?warehouseId=   what every location may hold, own rule and inherited
 *   PUT   /category-rules                set one rule on many locations (or back to inherit)
 *   POST  /category-rules/preview        what that change would do to stock already stored
 *   GET   /putaway-suggestions?warehouseId=&materialId=   bins for a part, best first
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
  checkPermission(PERMISSIONS.FACILITY_ZONE.CREATE),
  validateBody(createZoneSchema),
  storageController.createZone,
);

storageRoutes.get(
  '/zones',
  checkPermission(PERMISSIONS.FACILITY_ZONE.VIEW),
  validateQuery(listZonesQuerySchema),
  storageController.listZones,
);

storageRoutes.get(
  '/zones/:id',
  checkPermission(PERMISSIONS.FACILITY_ZONE.VIEW),
  storageController.getZone,
);

storageRoutes.patch(
  '/zones/:id',
  checkPermission(PERMISSIONS.FACILITY_ZONE.UPDATE),
  validateBody(updateZoneSchema),
  storageController.updateZone,
);

storageRoutes.post(
  '/aisles',
  checkPermission(PERMISSIONS.FACILITY_AISLE.CREATE),
  validateBody(createAisleSchema),
  storageController.createAisle,
);

storageRoutes.get(
  '/aisles',
  checkPermission(PERMISSIONS.FACILITY_AISLE.VIEW),
  validateQuery(listAislesQuerySchema),
  storageController.listAisles,
);

storageRoutes.get(
  '/aisles/:id',
  checkPermission(PERMISSIONS.FACILITY_AISLE.VIEW),
  storageController.getAisle,
);

storageRoutes.patch(
  '/aisles/:id',
  checkPermission(PERMISSIONS.FACILITY_AISLE.UPDATE),
  validateBody(updateAisleSchema),
  storageController.updateAisle,
);

storageRoutes.post(
  '/racks',
  checkPermission(PERMISSIONS.FACILITY_RACK.CREATE),
  validateBody(createRackSchema),
  storageController.createRack,
);

storageRoutes.get(
  '/racks',
  checkPermission(PERMISSIONS.FACILITY_RACK.VIEW),
  validateQuery(listRacksQuerySchema),
  storageController.listRacks,
);

storageRoutes.get(
  '/racks/:id',
  checkPermission(PERMISSIONS.FACILITY_RACK.VIEW),
  storageController.getRack,
);

storageRoutes.patch(
  '/racks/:id',
  checkPermission(PERMISSIONS.FACILITY_RACK.UPDATE),
  validateBody(updateRackSchema),
  storageController.updateRack,
);

storageRoutes.post(
  '/shelves',
  checkPermission(PERMISSIONS.FACILITY_SHELVE.CREATE),
  validateBody(createShelfSchema),
  storageController.createShelf,
);

storageRoutes.get(
  '/shelves',
  checkPermission(PERMISSIONS.FACILITY_SHELVE.VIEW),
  validateQuery(listShelvesQuerySchema),
  storageController.listShelves,
);

storageRoutes.get(
  '/shelves/:id',
  checkPermission(PERMISSIONS.FACILITY_SHELVE.VIEW),
  storageController.getShelf,
);

storageRoutes.patch(
  '/shelves/:id',
  checkPermission(PERMISSIONS.FACILITY_SHELVE.UPDATE),
  validateBody(updateShelfSchema),
  storageController.updateShelf,
);

storageRoutes.post(
  '/bins',
  checkPermission(PERMISSIONS.FACILITY_BIN.CREATE),
  validateBody(createBinSchema),
  storageController.createBin,
);

storageRoutes.get(
  '/bins',
  checkPermission(PERMISSIONS.FACILITY_BIN.VIEW),
  validateQuery(listBinsQuerySchema),
  storageController.listBins,
);

storageRoutes.get(
  '/bins/:id',
  checkPermission(PERMISSIONS.FACILITY_BIN.VIEW),
  storageController.getBin,
);

storageRoutes.patch(
  '/bins/:id',
  checkPermission(PERMISSIONS.FACILITY_BIN.UPDATE),
  validateBody(updateBinSchema),
  storageController.updateBin,
);

/*
 * What each location may hold. One rule resource across all five levels, so ticking racks and
 * bins together is one request under one permission rather than five.
 */
storageRoutes.get(
  '/category-rules',
  checkPermission(PERMISSIONS.STORAGE_RULE.VIEW),
  validateQuery(listStorageRulesQuerySchema),
  storageRulesController.list,
);

storageRoutes.put(
  '/category-rules',
  checkPermission(PERMISSIONS.STORAGE_RULE.UPDATE),
  validateBody(setStorageRulesSchema),
  storageRulesController.set,
);

// Read-only, but gated like the change it previews: it exists for whoever is about to make it.
storageRoutes.post(
  '/category-rules/preview',
  checkPermission(PERMISSIONS.STORAGE_RULE.UPDATE),
  validateBody(setStorageRulesSchema),
  storageRulesController.preview,
);

// Where a part should be put away, by the rules. Gated by stock:view rather than the rules'
// own key: it serves whoever is putting stock away, not whoever maps the store.
storageRoutes.get(
  '/putaway-suggestions',
  checkPermission(PERMISSIONS.STOCK.VIEW),
  validateQuery(putawaySuggestionsQuerySchema),
  storageRulesController.putawaySuggestions,
);
