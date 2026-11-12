import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Inventory events — facilities, items, stock and storage set up or moved by an org (either
 * portal), plus a catalogue request sent to Elecbits. The services return the records, so the
 * payloads carry the codes the rules print; the catalogue request's org name is loaded.
 */

const uuid = z.string().uuid();

const facilityPayloadSchema = z.object({
  facilityId: uuid,
  code: z.string(),
  name: z.string(),
  // The facility's manager — its participant.
  managerMembershipId: uuid.nullable(),
});

const stockMovePayloadSchema = z.object({
  transactionId: uuid,
  // Null until the movement is posted and numbered.
  transactionNo: z.string().nullable(),
});

export const inventoryEvents = [
  defineEvent('facility.plant_created', facilityPayloadSchema),
  defineEvent('facility.warehouse_created', facilityPayloadSchema),
  defineEvent(
    'inventory.item_created',
    z.object({ itemId: uuid, materialCode: z.string(), name: z.string() }),
  ),
  defineEvent('stock.added', stockMovePayloadSchema),
  defineEvent('stock.putaway', stockMovePayloadSchema),
  defineEvent(
    'storage.bin_created',
    z.object({ binId: uuid, binCode: z.string(), name: z.string() }),
  ),
  defineEvent(
    'catalogue.request_created',
    z.object({ requestId: uuid, kind: z.string(), name: z.string() }),
  ),
] as const;
