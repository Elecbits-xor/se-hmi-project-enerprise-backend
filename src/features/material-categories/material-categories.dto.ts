import type { MaterialCategoryRow } from '../../db/schema/index.js';
import type { MaterialCategory } from './material-categories.types.js';

/** Row -> response mapper. Pure, so the service stays rules + orchestration. */
export const toMaterialCategory = (row: MaterialCategoryRow): MaterialCategory => ({
  id: row.id,
  code: row.code,
  name: row.name,
  itemType: row.itemType,
  description: row.description,
  status: row.status,
  isShared: row.orgId === null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
