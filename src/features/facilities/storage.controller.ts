import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { storageEvents } from '../notifications/emitters/inventory.emitter.js';
import { withNotifications } from '../notifications/withNotifications.js';
import { createStorageRepository } from './storage.repository.js';
import type {
  CreateAisleInput,
  CreateBinInput,
  CreateRackInput,
  CreateShelfInput,
  CreateZoneInput,
  ListAislesQuery,
  ListBinsQuery,
  ListRacksQuery,
  ListShelvesQuery,
  ListZonesQuery,
  UpdateAisleInput,
  UpdateBinInput,
  UpdateRackInput,
  UpdateShelfInput,
  UpdateZoneInput,
} from './storage.schema.js';
import { createStorageService } from './storage.service.js';

/** Composition root: build the storage service with a request-scoped repository. */
const baseService = (req: Request) =>
  createStorageService({ repo: createStorageRepository(req.db) });

/** Announcing, from the caller's own face; a request with no membership announces nothing. */
const service = (req: Request) =>
  withNotifications(
    baseService(req),
    req.membership ? storageEvents(req.membership.portalType) : {},
  );

/** The caller's resolved org + membership, or a 403. Every handler needs both. */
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
 * Where a location sits, for the logs. A storage row's parent decides how it is picked and how
 * it is printed on a label, and it is the field a request most often gets wrong — so every
 * create and every edit records the placement it ended up with, not only the ones that moved.
 *
 * Nested under one key rather than spread, because a level's own id shares a name with the
 * ancestor id the level below it would carry (`aisleId` is the aisle's identity and a rack's
 * parent), and flattening the two into one object would have the ancestor silently overwrite
 * the identity. Only the ancestors the row actually has are reported: a key absent from the row
 * is a level this one cannot hang off at all, and logging it as null would read as "not set".
 */
const placement = (row: {
  warehouseId: string;
  zoneId?: string | null;
  aisleId?: string | null;
  rackId?: string | null;
  shelfId?: string | null;
}) => ({
  warehouseId: row.warehouseId,
  ...(row.zoneId !== undefined ? { zoneId: row.zoneId } : {}),
  ...(row.aisleId !== undefined ? { aisleId: row.aisleId } : {}),
  ...(row.rackId !== undefined ? { rackId: row.rackId } : {}),
  ...(row.shelfId !== undefined ? { shelfId: row.shelfId } : {}),
});

/**
 * HTTP layer for the storage grid. The route chain has already authenticated the caller, loaded
 * their membership and validated the body/query — so each handler reads the resolved context,
 * delegates, and logs the placement the write settled on.
 */
export const storageController = {
  // --- Zones ----------------------------------------------------------------

  createZone: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateZoneInput = req.body;

    const zone = await service(req).createZone(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        zoneId: zone.id,
        zoneCode: zone.zoneCode,
        warehouseId: zone.warehouseId,
        // An ESD or climate-controlled zone is the reason zones exist at all: what may be put
        // in it is restricted, so which kind was created is worth having in the record.
        isEsdProtected: zone.isEsdProtected,
        isClimateControlled:
          zone.minTemperatureC !== null ||
          zone.maxTemperatureC !== null ||
          zone.maxRelativeHumidityPercent !== null,
      },
      'storage zone created',
    );

    res.status(201).json(zone);
  },

  listZones: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListZonesQuery = res.locals.query;
    res.json(await service(req).listZones(orgId, query));
  },

  getZone: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getZone(orgId, uuidParam(req, 'id')));
  },

  updateZone: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateZoneInput = req.body;
    const id = uuidParam(req, 'id');

    const zone = await service(req).updateZone(orgId, id, data);

    req.log.info(
      // Status on every edit: retiring a zone stops anything new being stored in it, which is
      // the change here somebody will later need to date.
      { orgId, zoneId: id, status: zone.status, fields: Object.keys(data) },
      'storage zone updated',
    );

    res.json(zone);
  },

  // --- Aisles ---------------------------------------------------------------

  createAisle: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateAisleInput = req.body;

    const aisle = await service(req).createAisle(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        aisleId: aisle.id,
        aisleCode: aisle.aisleCode,
        placement: placement(aisle),
        traversalSequence: aisle.traversalSequence,
      },
      'storage aisle created',
    );

    res.status(201).json(aisle);
  },

  listAisles: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListAislesQuery = res.locals.query;
    res.json(await service(req).listAisles(orgId, query));
  },

  getAisle: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getAisle(orgId, uuidParam(req, 'id')));
  },

  updateAisle: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateAisleInput = req.body;
    const id = uuidParam(req, 'id');

    const aisle = await service(req).updateAisle(orgId, id, data);

    req.log.info(
      {
        orgId,
        aisleId: id,
        placement: placement(aisle),
        status: aisle.status,
        fields: Object.keys(data),
      },
      'storage aisle updated',
    );

    res.json(aisle);
  },

  // --- Racks ----------------------------------------------------------------

  createRack: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateRackInput = req.body;

    const rack = await service(req).createRack(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        rackId: rack.id,
        rackCode: rack.rackCode,
        placement: placement(rack),
      },
      'storage rack created',
    );

    res.status(201).json(rack);
  },

  listRacks: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListRacksQuery = res.locals.query;
    res.json(await service(req).listRacks(orgId, query));
  },

  getRack: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getRack(orgId, uuidParam(req, 'id')));
  },

  updateRack: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateRackInput = req.body;
    const id = uuidParam(req, 'id');

    const rack = await service(req).updateRack(orgId, id, data);

    req.log.info(
      {
        orgId,
        rackId: id,
        placement: placement(rack),
        status: rack.status,
        fields: Object.keys(data),
      },
      'storage rack updated',
    );

    res.json(rack);
  },

  // --- Shelves --------------------------------------------------------------

  createShelf: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateShelfInput = req.body;

    const shelf = await service(req).createShelf(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        shelfId: shelf.id,
        shelfCode: shelf.shelfCode,
        placement: placement(shelf),
        levelNumber: shelf.levelNumber,
      },
      'storage shelf created',
    );

    res.status(201).json(shelf);
  },

  listShelves: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListShelvesQuery = res.locals.query;
    res.json(await service(req).listShelves(orgId, query));
  },

  getShelf: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getShelf(orgId, uuidParam(req, 'id')));
  },

  updateShelf: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateShelfInput = req.body;
    const id = uuidParam(req, 'id');

    const shelf = await service(req).updateShelf(orgId, id, data);

    req.log.info(
      {
        orgId,
        shelfId: id,
        placement: placement(shelf),
        status: shelf.status,
        fields: Object.keys(data),
      },
      'storage shelf updated',
    );

    res.json(shelf);
  },

  // --- Bins -----------------------------------------------------------------

  createBin: async (req: Request, res: Response): Promise<void> => {
    const ctx = context(req);
    const data: CreateBinInput = req.body;

    const bin = await service(req).createBin(data, ctx);

    req.log.info(
      {
        orgId: ctx.orgId,
        binId: bin.id,
        binCode: bin.binCode,
        placement: placement(bin),
        // A bin that refuses mixed items is the one a putaway can be turned away from, so the
        // rule it was created with is recorded where a rejected putaway can be read against it.
        allowsMixedItems: bin.allowsMixedItems,
      },
      'storage bin created',
    );

    res.status(201).json(bin);
  },

  listBins: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const query: ListBinsQuery = res.locals.query;
    res.json(await service(req).listBins(orgId, query));
  },

  getBin: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    res.json(await service(req).getBin(orgId, uuidParam(req, 'id')));
  },

  updateBin: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: UpdateBinInput = req.body;
    const id = uuidParam(req, 'id');

    const bin = await service(req).updateBin(orgId, id, data);

    req.log.info(
      {
        orgId,
        binId: id,
        placement: placement(bin),
        status: bin.status,
        allowsMixedItems: bin.allowsMixedItems,
        fields: Object.keys(data),
      },
      'storage bin updated',
    );

    res.json(bin);
  },
};
