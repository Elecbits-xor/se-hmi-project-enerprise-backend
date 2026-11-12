import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { facilitiesEvents } from '../notifications/emitters/inventory.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createFacilitiesRepository } from './facilities.repository.js';
import type {
  CreatePlantInput,
  CreateWarehouseInput,
  ListPlantsQuery,
  ListWarehousesQuery,
  UpdatePlantInput,
  UpdateWarehouseInput,
} from './facilities.schema.js';
import { createFacilitiesService } from './facilities.service.js';

/** Composition root: build the facilities service with a request-scoped repository. */
const baseService = (req: Request) =>
  createFacilitiesService({ repo: createFacilitiesRepository(req.db) });

/** Announcing, from the caller's own face; a request with no membership announces nothing. */
const service = (req: Request) =>
  withNotifications(
    baseService(req),
    req.membership ? facilitiesEvents(req.membership.portalType) : {},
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
 * HTTP layer for facilities. The route chain has already authenticated the caller, loaded
 * their membership, and validated the body/query — so here we read the resolved context and
 * delegate.
 */
export const facilitiesController = {
  createPlant: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreatePlantInput = req.body;

    const plant = await service(req).createPlant(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        plantId: plant.id,
        plantCode: plant.plantCode,
        // A site created without a manager or an address is the onboarding path, and the one
        // whose gaps somebody has to come back and fill — worth being able to count.
        hasManager: plant.manager !== null,
        hasAddress: plant.addressId !== null,
        // A create that also repointed existing buildings changed rows the response does not
        // show, so this line is the only place that says it happened at all.
        attachedWarehouses: data.warehouseIds?.length ?? 0,
      },
      'plant created',
    );

    res.status(201).json(plant);
  },

  listPlants: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListPlantsQuery = res.locals.query;
    res.json(await service(req).listPlants(orgId, query));
  },

  getPlant: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getPlant(orgId, uuidParam(req, 'id')));
  },

  updatePlant: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdatePlantInput = req.body;
    const id = uuidParam(req, 'id');

    const plant = await service(req).updatePlant(orgId, id, data);

    req.log.info(
      // The status is logged on every edit, not only when it changed: retirement is the one
      // change here with operational consequences, and the log is where it is traced from.
      { orgId, plantId: id, status: plant.status, fields: Object.keys(data) },
      'plant updated',
    );

    res.json(plant);
  },

  createWarehouse: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateWarehouseInput = req.body;

    const warehouse = await service(req).createWarehouse(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        warehouseId: warehouse.id,
        warehouseCode: warehouse.warehouseCode,
        plantId: warehouse.plantId,
        // No plant means an offsite building (3PL, bonded, rented) — a different operational
        // animal from one inside a site of ours, so the distinction is recorded.
        offsite: warehouse.plantId === null,
      },
      'warehouse created',
    );

    res.status(201).json(warehouse);
  },

  listWarehouses: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListWarehousesQuery = res.locals.query;
    res.json(await service(req).listWarehouses(orgId, query));
  },

  getWarehouse: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getWarehouse(orgId, uuidParam(req, 'id')));
  },

  updateWarehouse: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateWarehouseInput = req.body;
    const id = uuidParam(req, 'id');

    const warehouse = await service(req).updateWarehouse(orgId, id, data);

    req.log.info(
      {
        orgId,
        warehouseId: id,
        plantId: warehouse.plantId,
        status: warehouse.status,
        fields: Object.keys(data),
      },
      'warehouse updated',
    );

    res.json(warehouse);
  },
};
