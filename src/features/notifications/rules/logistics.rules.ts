import type { EventOf, LogisticsEventType, RuleEntry } from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { plainRule } from './define.js';

/**
 * Who hears about deliveries, and what they're told. Challans are the vendor's own paperwork,
 * so they stay with its team; tracking updates reach the other side of the shipment; a status
 * change reaches both sides (the catalogue's defaults add the actor's own team).
 */

const shipmentTarget = (p: { shipmentId: string; projectId: string | null }) => ({
  kind: 'shipment',
  id: p.shipmentId,
  projectId: p.projectId ?? undefined,
});

export const logisticsRules: { [T in LogisticsEventType]: RuleEntry<EventOf<T>> } = {
  'shipment.challan_issued': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Delivery challan ${p.challanNumber} issued`,
      body: 'It travels with the shipment.',
      target: { kind: 'shipment', id: p.shipmentId },
      email: null,
    }),
  }),

  'shipment.challan_cancelled': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Delivery challan ${p.challanNumber} cancelled`,
      body: `Reason: ${p.reason}`,
      target: { kind: 'shipment', id: p.shipmentId },
      email: null,
    }),
  }),

  'shipment.tracking_updated': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: ({ payload: p }) => orgCounterparty(p.otherOrgId, p.otherPortal),
    render: ({ payload: p }) => ({
      title: `Shipment ${p.shipmentNumber} for order ${p.orderNumber} has a tracking update`,
      body: 'See where it is on the shipment timeline.',
      target: shipmentTarget(p),
      email: null,
    }),
  }),

  'shipment.status_changed': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: ({ payload: p }) => orgCounterparty(p.otherOrgId, p.otherPortal),
    render: ({ payload: p }) => ({
      title: `Shipment ${p.shipmentNumber} for order ${p.orderNumber} is now ${p.status.replace(/_/g, ' ')}`,
      body: 'Follow it on the order.',
      target: shipmentTarget(p),
      email: null,
    }),
  }),
};
