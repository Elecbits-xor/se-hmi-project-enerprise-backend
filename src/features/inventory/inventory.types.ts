import type { z } from 'zod';
import type {
  inventoryItemSchema,
  inventoryItemSummarySchema,
  inventoryListSchema,
  inventoryPackagingSchema,
  mpnLookupSchema,
} from './inventory.schema.js';

/**
 * Inventory domain types — inferred from the Zod schemas so the type, the runtime
 * shape, and the OpenAPI docs share one definition.
 */
export type InventoryItem = z.infer<typeof inventoryItemSchema>;
export type InventoryItemSummary = z.infer<typeof inventoryItemSummarySchema>;
export type InventoryPackaging = z.infer<typeof inventoryPackagingSchema>;
export type InventoryList = z.infer<typeof inventoryListSchema>;
export type MpnLookup = z.infer<typeof mpnLookupSchema>;
