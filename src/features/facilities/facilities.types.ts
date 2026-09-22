import type { z } from 'zod';
import type {
  plantListSchema,
  plantSchema,
  plantSummarySchema,
  warehouseListSchema,
  warehouseSchema,
} from './facilities.schema.js';

/**
 * Facilities domain types — inferred from the Zod schemas so the type, the runtime shape
 * and the OpenAPI document share one definition.
 */
export type Plant = z.infer<typeof plantSchema>;
export type PlantSummary = z.infer<typeof plantSummarySchema>;
export type PlantList = z.infer<typeof plantListSchema>;
export type Warehouse = z.infer<typeof warehouseSchema>;
export type WarehouseList = z.infer<typeof warehouseListSchema>;
