import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { facilitiesController } from './facilities.controller.js';
import {
  createPlantSchema,
  createWarehouseSchema,
  listPlantsQuerySchema,
  listWarehousesQuerySchema,
  updatePlantSchema,
  updateWarehouseSchema,
} from './facilities.schema.js';

/**
 * Facilities routes (mounted at /{portal}/orgs/:orgId/facilities).
 *
 *   POST  /plants          create a site
 *   GET   /plants          list, with search / status filter and live-building counts
 *   GET   /plants/:id      one site
 *   PATCH /plants/:id      edit, including retiring it
 *   POST  /warehouses      create a building, in a site or offsite
 *   GET   /warehouses      list, optionally narrowed to one site
 *   GET   /warehouses/:id  one building
 *   PATCH /warehouses/:id  edit, including moving it between sites and retiring it
 *
 * Mounted on BOTH the customer and vendor trees, deliberately: a plant is a plant whether
 * the org is buying or selling that day, so this is org-scoped like inventory, addresses and
 * billing profiles rather than portal-scoped. Nothing below reads `req.portalType`.
 *
 * There is no DELETE anywhere. Stock, receipts and quality records point at a facility
 * forever, so `status: 'disabled'` is how a site or a building leaves service — a delete
 * would take the evidence of everything that happened there with it.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the
 * org in the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const facilitiesRoutes = Router({ mergeParams: true });

facilitiesRoutes.use(authenticate, loadMembership);

facilitiesRoutes.post(
  '/plants',
  checkPermission(PERMISSIONS.FACILITY_PLANT.CREATE),
  validateBody(createPlantSchema),
  facilitiesController.createPlant,
);

facilitiesRoutes.get(
  '/plants',
  checkPermission(PERMISSIONS.FACILITY_PLANT.VIEW),
  validateQuery(listPlantsQuerySchema),
  facilitiesController.listPlants,
);

facilitiesRoutes.get(
  '/plants/:id',
  checkPermission(PERMISSIONS.FACILITY_PLANT.VIEW),
  facilitiesController.getPlant,
);

facilitiesRoutes.patch(
  '/plants/:id',
  checkPermission(PERMISSIONS.FACILITY_PLANT.UPDATE),
  validateBody(updatePlantSchema),
  facilitiesController.updatePlant,
);

facilitiesRoutes.post(
  '/warehouses',
  checkPermission(PERMISSIONS.FACILITY_WAREHOUSE.CREATE),
  validateBody(createWarehouseSchema),
  facilitiesController.createWarehouse,
);

facilitiesRoutes.get(
  '/warehouses',
  checkPermission(PERMISSIONS.FACILITY_WAREHOUSE.VIEW),
  validateQuery(listWarehousesQuerySchema),
  facilitiesController.listWarehouses,
);

facilitiesRoutes.get(
  '/warehouses/:id',
  checkPermission(PERMISSIONS.FACILITY_WAREHOUSE.VIEW),
  facilitiesController.getWarehouse,
);

facilitiesRoutes.patch(
  '/warehouses/:id',
  checkPermission(PERMISSIONS.FACILITY_WAREHOUSE.UPDATE),
  validateBody(updateWarehouseSchema),
  facilitiesController.updateWarehouse,
);
