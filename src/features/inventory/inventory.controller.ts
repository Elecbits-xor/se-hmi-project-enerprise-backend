import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';
import { getConfiguredProviders } from '../sourcing/providers/index.js';
import { createCatalogRepository } from '../sourcing/sourcing.catalog.repository.js';
import { createCatalogueLookup } from '../sourcing/sourcing.catalogue-lookup.js';
import { inventoryItemEvents } from '../notifications/emitters/inventory.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createInventoryRepository } from './inventory.repository.js';
import type {
  CreateInventoryItemInput,
  CreatePackagingInput,
  ListInventoryQuery,
  MpnLookupQuery,
  UpdateInventoryItemInput,
  UpdatePackagingInput,
} from './inventory.schema.js';
import { createInventoryService } from './inventory.service.js';

/** Composition root: build the inventory service with request-scoped repositories. */
const baseService = (req: Request) => {
  const distributorCategories = createDistributorCategoriesService({
    repo: createDistributorCategoriesRepository(req.db),
    log: req.log,
  });
  return createInventoryService({
    repo: createInventoryRepository(req.db),
    db: req.db,
    log: req.log,
    catalogueLookup: createCatalogueLookup({
      catalog: createCatalogRepository(req.db),
      providers: getConfiguredProviders(),
      distributorCategories,
      log: req.log,
    }),
    distributorCategories,
  });
};

/** Announcing, from the caller's own face; a request with no membership announces nothing. */
const service = (req: Request) =>
  withNotifications(
    baseService(req),
    req.membership ? inventoryItemEvents(req.membership.portalType) : {},
  );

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
        materialId: item.id,
        materialCode: item.materialCode,
        mpn: item.mpn,
        // Whether the global catalog knew this part — the two cases behave differently
        // downstream (no datasheet, no HSN), so it is worth being able to count them.
        catalogLinked: item.componentId !== null,
        packagings: item.packagings.length,
        openingStockLines: data.openingStock?.lines.length ?? 0,
      },
      'inventory item created',
    );

    res.status(201).json(item);
  },

  lookupMpn: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed by validateQuery (see the route).
    const query: MpnLookupQuery = res.locals.query;
    const lookup = await service(req).lookupMpn(orgId, query);
    req.log.info(
      {
        orgId,
        mpn: query.mpn,
        found: lookup.part !== null,
        category: lookup.category.code,
        alreadyHeld: lookup.existingItem !== null,
        timedOut: lookup.timedOut,
      },
      'inventory MPN looked up',
    );
    res.json(lookup);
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
    const { orgId } = context(req);
    const data: UpdateInventoryItemInput = req.body;
    const id = uuidParam(req, 'id');

    const item = await service(req).updateItem(orgId, id, data);

    // Field NAMES, not values: enough to see a policy change in the logs without copying the
    // record into them.
    req.log.info(
      { orgId, materialId: id, fields: Object.keys(data) },
      'inventory item updated',
    );
    res.json(item);
  },

  addPackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: CreatePackagingInput = req.body;
    const itemId = uuidParam(req, 'itemId');

    const packaging = await service(req).addPackaging(orgId, itemId, data);

    req.log.info(
      {
        orgId,
        inventoryItemId: itemId,
        packagingId: packaging.id,
        formId: packaging.packagingId,
      },
      'inventory packaging added',
    );

    res.status(201).json(packaging);
  },

  updatePackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdatePackagingInput = req.body;
    const itemId = uuidParam(req, 'itemId');
    const packagingId = uuidParam(req, 'packagingId');

    const packaging = await service(req).updatePackaging(
      orgId,
      itemId,
      packagingId,
      data,
    );

    req.log.info(
      { orgId, inventoryItemId: itemId, packagingId, formId: packaging.packagingId },
      'inventory packaging updated',
    );

    res.json(packaging);
  },

  removePackaging: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const itemId = uuidParam(req, 'itemId');
    const packagingId = uuidParam(req, 'packagingId');

    await service(req).removePackaging(orgId, itemId, packagingId);

    req.log.info(
      { orgId, inventoryItemId: itemId, packagingId },
      'inventory packaging removed',
    );

    res.status(204).send();
  },
};
