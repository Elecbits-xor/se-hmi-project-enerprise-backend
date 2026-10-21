import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { checkPermission, loadMembership } from '../../middleware/authorize.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { validateQuery } from '../../middleware/validateQuery.js';
import { materialCategoriesController } from './material-categories.controller.js';
import {
  createMaterialCategorySchema,
  listMaterialCategoriesQuerySchema,
  updateMaterialCategorySchema,
} from './material-categories.schema.js';

/**
 * An organization's material categories (Resistor, Capacitor, PCB…).
 *
 *   GET    /        the org's categories (`?status=`, `?itemType=`, `?search=`)
 *   POST   /        add one
 *   PATCH  /:id     rename, describe, retire or restore it
 *
 * The SAME router is mounted on the customer and the vendor trees: a category belongs to the org,
 * and both faces file the same materials under it.
 *
 * `mergeParams` so `:orgId` reaches `loadMembership`.
 */
export const materialCategoriesRoutes = Router({ mergeParams: true });

materialCategoriesRoutes.use(authenticate, loadMembership);

materialCategoriesRoutes.get(
  '/',
  checkPermission(PERMISSIONS.MATERIAL_CATEGORY.VIEW),
  validateQuery(listMaterialCategoriesQuerySchema),
  materialCategoriesController.list,
);
materialCategoriesRoutes.post(
  '/',
  checkPermission(PERMISSIONS.MATERIAL_CATEGORY.CREATE),
  validateBody(createMaterialCategorySchema),
  materialCategoriesController.create,
);
materialCategoriesRoutes.patch(
  '/:id',
  checkPermission(PERMISSIONS.MATERIAL_CATEGORY.UPDATE),
  validateBody(updateMaterialCategorySchema),
  materialCategoriesController.update,
);
