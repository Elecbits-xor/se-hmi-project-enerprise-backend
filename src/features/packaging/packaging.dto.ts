import type { PackagingRow } from '../../db/schema/index.js';
import type { Packaging } from './packaging.types.js';

/**
 * Row -> response mapper for the packaging list. Pure, no I/O, so the service stays rules +
 * orchestration. The return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */
export const toPackaging = (row: PackagingRow): Packaging => ({
  id: row.id,
  code: row.code,
  name: row.name,
  symbol: row.symbol,
  description: row.description,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
