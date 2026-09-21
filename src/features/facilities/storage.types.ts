import type { z } from 'zod';
import type {
  aisleListSchema,
  aisleSchema,
  binListSchema,
  binSchema,
  rackListSchema,
  rackSchema,
  shelfListSchema,
  shelfSchema,
  zoneListSchema,
  zoneSchema,
} from './storage.schema.js';

/**
 * Storage-grid domain types — inferred from the Zod schemas so the type, the runtime shape
 * and the OpenAPI document share one definition.
 */
export type Zone = z.infer<typeof zoneSchema>;
export type ZoneList = z.infer<typeof zoneListSchema>;
export type Aisle = z.infer<typeof aisleSchema>;
export type AisleList = z.infer<typeof aisleListSchema>;
export type Rack = z.infer<typeof rackSchema>;
export type RackList = z.infer<typeof rackListSchema>;
export type Shelf = z.infer<typeof shelfSchema>;
export type ShelfList = z.infer<typeof shelfListSchema>;
export type Bin = z.infer<typeof binSchema>;
export type BinList = z.infer<typeof binListSchema>;
