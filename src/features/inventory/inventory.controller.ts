import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createInventoryRepository } from './inventory.repository.js';
import type {
  CreateInventoryItemInput,
  CreatePackagingInput,
  ListEventsQuery,
  ListInventoryQuery,
  UpdateInventoryItemInput,
  UpdatePackagingInput,
} from './inventory.schema.js';
import { createInventoryService } from './inventory.service.js';

/** Composition root: build the inventory service with request-scoped repositories. */
const service = (req: Request) =>
  createInventoryService({ repo: createInventoryRepository(req.db) });

/** The caller's resolved org + membership, or a 403. Every handler needs both, so the
 *  check lives in one place rather than at the top of each. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return {
    orgId: req.membership.orgId,
    membershipId: req.membership.membershipId,
  };
};

/** A validated uuid path param, or a 400 naming which one was wrong. */
const uuidParam = (req: Request, name: string): string => {
  const value = req.params[name];
  if (!isUuid(value)) throw createError(400, `Invalid ${name}`);
  return value;
};

/**
 * HTTP layer for inventory. The route chain has already authenticated the caller, loaded
 * their membership, and validated the body/query — so here we read the resolved context
 * and delegate.
 */
export const inventoryController = {
  createItem: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateInventoryItemInput = req.body;

    const item = await service(req).createItem(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        inventoryItemId: item.id,
        mpn: item.mpn,
        // Whether the global catalog knew this part — the two cases behave differently
        // downstream (no datasheet, no HSN), so it is worth being able to count them.
        catalogLinked: item.componentId !== null,
        packagings: item.packagings.length,
      },
      'inventory item created',
    );

    res.status(201).json(item);
  },

  listItems: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListInventoryQuery = res.locals.query;
    res.json(await service(req).listItems(orgId, query));
  },

  getItem: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getItem(orgId, uuidParam(req, 'id')));
  },

  updateItem: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: UpdateInventoryItemInput = req.body;
    const id = uuidParam(req, 'id');

    const item = await service(req).updateItem(orgId, id, data, membershipId);

    req.log.info({ orgId, inventoryItemId: id }, 'inventory item updated');
    res.json(item);
  },

  addPackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: CreatePackagingInput = req.body;
    const itemId = uuidParam(req, 'itemId');

    const packaging = await service(req).addPackaging(orgId, itemId, data, membershipId);

    req.log.info(
      {
        orgId,
        inventoryItemId: itemId,
        packagingId: packaging.id,
        packaging: packaging.packaging,
        stock: packaging.stock,
      },
      'inventory packaging added',
    );

    res.status(201).json(packaging);
  },

  updatePackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: UpdatePackagingInput = req.body;
    const itemId = uuidParam(req, 'itemId');
    const packagingId = uuidParam(req, 'packagingId');

    const packaging = await service(req).updatePackaging(
      orgId,
      itemId,
      packagingId,
      data,
      membershipId,
    );

    req.log.info(
      { orgId, inventoryItemId: itemId, packagingId, stock: packaging.stock },
      'inventory packaging updated',
    );

    res.json(packaging);
  },

  removePackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const itemId = uuidParam(req, 'itemId');
    const packagingId = uuidParam(req, 'packagingId');

    await service(req).removePackaging(orgId, itemId, packagingId, membershipId);

    req.log.info(
      { orgId, inventoryItemId: itemId, packagingId },
      'inventory packaging removed',
    );

    res.status(204).send();
  },

  listEvents: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListEventsQuery = res.locals.query;
    res.json(await service(req).listEvents(orgId, uuidParam(req, 'id'), query));
  },
};
