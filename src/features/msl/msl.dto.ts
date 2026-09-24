import type { GlobalMslLevelRow } from '../../db/schema/index.js';
import type { MslLevel } from './msl.types.js';

/**
 * Row -> response mapper for the MSL list. Pure, no I/O, so the service stays rules +
 * orchestration. The return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */
export const toMslLevel = (row: GlobalMslLevelRow): MslLevel => ({
  id: row.id,
  code: row.code,
  name: row.name,
  floorLife: row.floorLife,
  description: row.description,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
