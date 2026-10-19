import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createMaterialCategoriesRepository } from './material-categories.repository.js';
import type {
  CreateMaterialCategoryInput,
  ListMaterialCategoriesQuery,
  UpdateMaterialCategoryInput,
} from './material-categories.schema.js';
import { createMaterialCategoriesService } from './material-categories.service.js';

/**
 * HTTP layer for an org's material categories. The router has authenticated the caller and loaded
 * their membership; this composition root wires the service to the request-scoped db.
 *
 * One router serves the customer and the vendor trees: categories belong to the org, not to a
 * face, so nothing here reads the portal.
 */
const service = (req: Request) =>
  createMaterialCategoriesService({ repo: createMaterialCategoriesRepository(req.db) });

const scopeOf = (req: Request) => {
  if (!req.membership) throw createError(403, 'No organization membership');
  const { orgId, membershipId } = req.membership;
  return { orgId, membershipId };
};

/** The `{id}` path param, validated before it reaches a query. */
const idOf = (req: Request): string => {
  const { id } = req.params;
  if (!id || !isUuid(id)) {
    throw createError(400, 'Invalid category id', {
      code: 'MATERIAL_CATEGORY_INVALID_ID',
    });
  }
  return id;
};

export const materialCategoriesController = {
  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = scopeOf(req);
    // From `res.locals`, where validateQuery leaves the parsed value: `req.query` is read-only.
    const query: ListMaterialCategoriesQuery = res.locals.query;
    res.json(await service(req).list(orgId, query));
  },

  create: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = scopeOf(req);
    const data: CreateMaterialCategoryInput = req.body;
    const category = await service(req).create(orgId, data, membershipId);
    req.log.info(
      {
        orgId,
        categoryId: category.id,
        code: category.code,
        itemType: category.itemType,
      },
      'material category created',
    );
    res.status(201).json(category);
  },

  update: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = scopeOf(req);
    const data: UpdateMaterialCategoryInput = req.body;
    const category = await service(req).update(orgId, idOf(req), data);
    req.log.info(
      {
        orgId,
        categoryId: category.id,
        fields: Object.keys(data),
        status: category.status,
      },
      'material category updated',
    );
    res.json(category);
  },
};
