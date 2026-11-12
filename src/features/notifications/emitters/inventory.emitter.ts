import type { CatalogueRequestService } from '../../catalogue-requests/catalogue-request.service.js';
import type { FacilitiesService } from '../../facilities/facilities.service.js';
import type { StorageService } from '../../facilities/storage.service.js';
import type { InventoryService } from '../../inventory/inventory.service.js';
import type { StockService } from '../../stock/stock.service.js';
import type { PortalType } from '../../../shared/constants/constants.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Inventory events. These routes are mounted on both faces and the services take no portal, so
 * each map is built per request from the caller's own face — the controller passes
 * `req.membership.portalType`, never a value from the request body.
 */

const actorOn =
  (portalType: PortalType) =>
  (orgId: string, membershipId: string): EventActor => ({
    membershipId,
    orgId,
    portalType,
  });

export const facilitiesEvents = (portal: PortalType): EventMap<FacilitiesService> => {
  const actor = actorOn(portal);
  return {
    createPlant: ([, ctx], plant) => ({
      type: 'facility.plant_created',
      actor: actor(ctx.orgId, ctx.membershipId),
      payload: {
        facilityId: plant.id,
        code: plant.plantCode,
        name: plant.name,
        managerMembershipId: plant.manager?.id ?? null,
      },
    }),
    createWarehouse: ([, ctx], warehouse) => ({
      type: 'facility.warehouse_created',
      actor: actor(ctx.orgId, ctx.membershipId),
      payload: {
        facilityId: warehouse.id,
        code: warehouse.warehouseCode,
        name: warehouse.name,
        managerMembershipId: warehouse.manager?.id ?? null,
      },
    }),
  };
};

export const inventoryItemEvents = (portal: PortalType): EventMap<InventoryService> => ({
  createItem: ([, ctx], item) => ({
    type: 'inventory.item_created',
    actor: actorOn(portal)(ctx.orgId, ctx.membershipId),
    payload: { itemId: item.id, materialCode: item.materialCode, name: item.name },
  }),
});

export const stockEvents = (portal: PortalType): EventMap<StockService> => {
  const actor = actorOn(portal);
  return {
    addStock: ([orgId, , membershipId], result) => ({
      type: 'stock.added',
      actor: actor(orgId, membershipId),
      payload: {
        transactionId: result.transactionId,
        transactionNo: result.transactionNo,
      },
    }),
    putaway: ([orgId, , membershipId], result) => ({
      type: 'stock.putaway',
      actor: actor(orgId, membershipId),
      payload: {
        transactionId: result.transactionId,
        transactionNo: result.transactionNo,
      },
    }),
  };
};

export const storageEvents = (portal: PortalType): EventMap<StorageService> => ({
  createBin: ([, ctx], bin) => ({
    type: 'storage.bin_created',
    actor: actorOn(portal)(ctx.orgId, ctx.membershipId),
    payload: { binId: bin.id, binCode: bin.binCode, name: bin.name },
  }),
});

export const catalogueRequestEvents = (
  portal: PortalType,
): EventMap<CatalogueRequestService> => ({
  create: ([, ctx], request) => ({
    type: 'catalogue.request_created',
    actor: actorOn(portal)(ctx.orgId, ctx.membershipId),
    payload: { requestId: request.id, kind: request.kind, name: request.name },
  }),
});
