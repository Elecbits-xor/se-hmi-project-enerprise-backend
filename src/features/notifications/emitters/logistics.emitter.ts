import type { ShipmentDocumentService } from '../../orders/orders.documents.service.js';
import type { OrderActor, OrdersService } from '../../orders/orders.service.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Logistics events. Challans are issued by the seller; a challan call without a member announces
 * nothing. Shipment updates name the org on the other side from the actor's own side of the order.
 */

const vendor = (orgId: string, membershipId: string): EventActor => ({
  membershipId,
  orgId,
  portalType: 'vendor',
});

type Shipment = Awaited<ReturnType<OrdersService['transitionShipment']>>;

const shipmentPayload = (actor: OrderActor, shipment: Shipment) => {
  const sellerActs = actor.scope.side === 'seller';
  return {
    shipmentId: shipment.id,
    shipmentNumber: shipment.shipmentNumber,
    orderId: shipment.orderId,
    orderNumber: shipment.orderNumber,
    projectId: shipment.projectId ?? null,
    otherOrgId: sellerActs ? shipment.buyerOrg.id : shipment.sellerOrg.id,
    otherPortal: sellerActs ? ('customer' as const) : ('vendor' as const),
    status: shipment.status,
  };
};

const orderActor = (actor: OrderActor): EventActor => ({
  membershipId: actor.membershipId,
  orgId: actor.scope.orgId,
  portalType: actor.scope.side === 'seller' ? 'vendor' : 'customer',
});

export const challanEvents: EventMap<ShipmentDocumentService> = {
  issueChallan: ([orgId, , shipmentId, , membershipId], challan) =>
    membershipId
      ? {
          type: 'shipment.challan_issued',
          actor: vendor(orgId, membershipId),
          payload: {
            shipmentId,
            challanId: challan.id,
            challanNumber: challan.challanNumber,
          },
        }
      : null,
  cancelChallan: ([orgId, shipmentId, input, membershipId], challan) =>
    membershipId
      ? {
          type: 'shipment.challan_cancelled',
          actor: vendor(orgId, membershipId),
          payload: {
            shipmentId,
            challanId: challan.id,
            challanNumber: challan.challanNumber,
            reason: input.reason,
          },
        }
      : null,
};

export const shipmentEvents: EventMap<OrdersService> = {
  addShipmentEvent: ([actor], shipment) => ({
    type: 'shipment.tracking_updated',
    actor: orderActor(actor),
    payload: shipmentPayload(actor, shipment),
  }),
  transitionShipment: ([actor], shipment) => ({
    type: 'shipment.status_changed',
    actor: orderActor(actor),
    payload: shipmentPayload(actor, shipment),
  }),
};
