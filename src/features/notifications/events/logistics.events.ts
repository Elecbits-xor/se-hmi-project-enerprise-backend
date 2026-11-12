import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Logistics events — a vendor's delivery challans and its shipments' progress. Challans concern
 * the vendor's own team; tracking reaches the buyer, and a status change both sides.
 */

const uuid = z.string().uuid();

const challanPayloadSchema = z.object({
  shipmentId: uuid,
  challanId: uuid,
  challanNumber: z.string(),
});

const shipmentPayloadSchema = z.object({
  shipmentId: uuid,
  shipmentNumber: z.string(),
  orderId: uuid,
  orderNumber: z.string(),
  projectId: uuid.nullable(),
  // The org on the other side of the shipment from the actor, and its face.
  otherOrgId: uuid,
  otherPortal: z.enum(['customer', 'vendor']),
  status: z.string(),
});

export const logisticsEvents = [
  defineEvent('shipment.challan_issued', challanPayloadSchema),
  defineEvent(
    'shipment.challan_cancelled',
    challanPayloadSchema.extend({ reason: z.string() }),
  ),
  defineEvent('shipment.tracking_updated', shipmentPayloadSchema),
  defineEvent('shipment.status_changed', shipmentPayloadSchema),
] as const;
