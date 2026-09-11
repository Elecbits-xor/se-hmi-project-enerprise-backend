import type { z } from 'zod';
import type {
  inventoryEventListSchema,
  inventoryItemEventSchema,
  inventoryItemSchema,
  inventoryItemSummarySchema,
  inventoryListSchema,
  inventoryPackagingSchema,
} from './inventory.schema.js';

/**
 * Inventory domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */
export type InventoryItem = z.infer<typeof inventoryItemSchema>;
export type InventoryItemSummary = z.infer<typeof inventoryItemSummarySchema>;
export type InventoryPackaging = z.infer<typeof inventoryPackagingSchema>;
export type InventoryList = z.infer<typeof inventoryListSchema>;
export type InventoryItemEvent = z.infer<typeof inventoryItemEventSchema>;
export type InventoryEventList = z.infer<typeof inventoryEventListSchema>;

/**
 * The event vocabulary this feature writes today.
 *
 * A plain const, not a pg enum and not a Zod enum on any request: events are written by
 * the server, never supplied by a client, and the set is expected to grow as the
 * automatic path lands. Naming them here keeps the strings out of the service's body,
 * so a rename is one edit rather than a grep.
 */
export const INVENTORY_EVENTS = {
  itemCreated: 'item_created',
  itemUpdated: 'item_updated',
  packagingAdded: 'packaging_added',
  packagingUpdated: 'packaging_updated',
  packagingRemoved: 'packaging_removed',
} as const;

export type InventoryEventType = (typeof INVENTORY_EVENTS)[keyof typeof INVENTORY_EVENTS];
