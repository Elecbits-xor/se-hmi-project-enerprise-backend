import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { inventoryController } from './inventory.controller.js';
import {
  createInventoryItemSchema,
  createPackagingSchema,
  listEventsQuerySchema,
  listInventoryQuerySchema,
  updateInventoryItemSchema,
  updatePackagingSchema,
} from './inventory.schema.js';

/**
 * Inventory routes (mounted at /{portal}/orgs/:orgId/inventory).
 *
 *   POST   /items                                 add a part to the org's inventory
 *   GET    /items                                 list, with search / in-stock filter
 *   GET    /items/:id                             one part with its packaging forms
 *   PATCH  /items/:id                             edit the descriptive fields only
 *   GET    /items/:id/events                      the part's history timeline
 *   POST   /items/:itemId/packagings              add a packaging form
 *   PATCH  /items/:itemId/packagings/:packagingId update stock and/or pricing
 *   DELETE /items/:itemId/packagings/:packagingId remove a packaging form
 *
 * Mounted on BOTH the customer and vendor trees, and that is deliberate. Inventory is
 * org-scoped, not portal-scoped: a vendor stocking parts to sell and a customer tracking
 * parts it owns are the same fact about the same company, so this belongs with billing
 * profiles and addresses ("one company, one GSTIN") rather than with the project tables
 * that must stay apart per face (docs/14 D6). Nothing below reads `req.portalType`.
 *
 * There is no DELETE for an item: its history is evidence of stock that physically moved,
 * and the events cascade with the row. Removing every packaging form leaves a part with
 * zero stock, which is the honest way to retire one.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the
 * org in the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const inventoryRoutes = Router({ mergeParams: true });

inventoryRoutes.use(authenticate, loadMembership);

inventoryRoutes.post(
  '/items',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.CREATE),
  validateBody(createInventoryItemSchema),
  inventoryController.createItem,
);

inventoryRoutes.get(
  '/items',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.VIEW),
  validateQuery(listInventoryQuerySchema),
  inventoryController.listItems,
);

inventoryRoutes.get(
  '/items/:id',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.VIEW),
  inventoryController.getItem,
);

inventoryRoutes.patch(
  '/items/:id',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.UPDATE),
  validateBody(updateInventoryItemSchema),
  inventoryController.updateItem,
);

inventoryRoutes.get(
  '/items/:id/events',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.VIEW),
  validateQuery(listEventsQuerySchema),
  inventoryController.listEvents,
);

inventoryRoutes.post(
  '/items/:itemId/packagings',
  checkPermission(PERMISSIONS.INVENTORY_PACKAGING.CREATE),
  validateBody(createPackagingSchema),
  inventoryController.addPackaging,
);

inventoryRoutes.patch(
  '/items/:itemId/packagings/:packagingId',
  checkPermission(PERMISSIONS.INVENTORY_PACKAGING.UPDATE),
  validateBody(updatePackagingSchema),
  inventoryController.updatePackaging,
);

inventoryRoutes.delete(
  '/items/:itemId/packagings/:packagingId',
  checkPermission(PERMISSIONS.INVENTORY_PACKAGING.DELETE),
  inventoryController.removePackaging,
);
