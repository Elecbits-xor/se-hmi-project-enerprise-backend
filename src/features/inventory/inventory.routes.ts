import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { inventoryController } from './inventory.controller.js';
import {
  createInventoryItemSchema,
  createPackagingSchema,
  listInventoryQuerySchema,
  mpnLookupQuerySchema,
  updateInventoryItemSchema,
  updatePackagingSchema,
} from './inventory.schema.js';

/**
 * Inventory routes (mounted at /{portal}/orgs/:orgId/inventory).
 *   POST   /items                                 add a part, optionally with opening stock
 *   GET    /mpn-lookup?mpn=                       what adding a part with this MPN would do
 *   GET    /items                                 list, with search / in-stock filter
 *   GET    /items/:id                             one part with its packaging forms
 *   PATCH  /items/:id                             edit the descriptive fields only
 *   POST   /items/:itemId/packagings              add a packaging form
 *   PATCH  /items/:itemId/packagings/:packagingId update pricing (NOT stock — see the schema)
 *   DELETE /items/:itemId/packagings/:packagingId remove a packaging form
 *
 * Mounted on BOTH the customer and vendor trees, and that is deliberate. Inventory is
 * org-scoped, not portal-scoped: a vendor stocking parts to sell and a customer tracking
 * parts it owns are the same fact about the same company, so this belongs with billing
 * profiles and addresses ("one company, one GSTIN") rather than with the project tables
 * that must stay apart per face (docs/14 D6). Nothing below reads `req.portalType`.
 *
 * There is no DELETE for an item. Quantity history lives on stock movements, which name
 * the material, so removing the part would orphan that ledger. Removing every packaging
 * form leaves a part with zero stock, which is the honest way to retire one.
 *
 * Protected: the caller must present a valid Cognito access token and be a member of the
 * org in the path. `mergeParams` so `:orgId` from the parent mount reaches loadMembership.
 */
export const inventoryRoutes = Router({ mergeParams: true });

inventoryRoutes.use(authenticate, loadMembership);

/**
 * Opening stock puts material on the books with no PO, GRN or inspection behind it, so a create
 * that carries any needs `stock:adjust` as well. A create without it stays open to whoever may
 * add parts. Runs after `validateBody`, so it reads the parsed body.
 */
const checkOpeningStockPermission: RequestHandler = (req, res, next) =>
  req.body?.openingStock
    ? checkPermission(PERMISSIONS.STOCK.ADJUST)(req, res, next)
    : next();

inventoryRoutes.post(
  '/items',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.CREATE),
  validateBody(createInventoryItemSchema),
  checkOpeningStockPermission,
  inventoryController.createItem,
);

/**
 * Gated by create, not view: it exists to fill in the add-part form, and it can call the
 * distributors (a rate-limited quota) for an MPN the catalogue lacks. Outside `/items` so the
 * path cannot be read as an item id.
 */
inventoryRoutes.get(
  '/mpn-lookup',
  checkPermission(PERMISSIONS.INVENTORY_ITEM.CREATE),
  validateQuery(mpnLookupQuerySchema),
  inventoryController.lookupMpn,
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
