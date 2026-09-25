import type { LotKind } from '../../shared/constants/constants.js';
import type { PendingPutaway, StockPosition } from './stock.types.js';

/**
 * Row -> response mappers for stock. Pure: no awaits, no repository, no logger.
 *
 * The numbers pass through untouched. `quantity` is a bigint read as a number, and the DTO
 * deliberately does not divide it by anything or attach a unit symbol — it is already in the
 * item's base unit, and a mapper that "helpfully" converted would be the only place in the model
 * where a quantity changed meaning.
 */

type PositionRow = {
  id: string;
  materialId: string;
  itemName: string;
  materialCode: string;
  binId: string;
  binCode: string;
  warehouseId: string;
  lotId: string | null;
  lotCode: string | null;
  expiresAt: Date | null;
  qualityState: StockPosition['qualityState'];
  lotKind: LotKind | null;
  ownerOrgId: string | null;
  ownerProjectId: string | null;
  quantity: number;
  firstReceivedAt: Date | null;
  lastMovementAt: Date | null;
};

export const toStockPosition = (row: PositionRow): StockPosition => ({
  id: row.id,
  materialId: row.materialId,
  itemName: row.itemName,
  materialCode: row.materialCode,
  binId: row.binId,
  binCode: row.binCode,
  warehouseId: row.warehouseId,
  lotId: row.lotId,
  lotCode: row.lotCode,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  qualityState: row.qualityState,
  lotKind: row.lotKind,
  ownerOrgId: row.ownerOrgId,
  ownerProjectId: row.ownerProjectId,
  quantity: row.quantity,
  firstReceivedAt: row.firstReceivedAt?.toISOString() ?? null,
  lastMovementAt: row.lastMovementAt?.toISOString() ?? null,
});

type PendingRow = Omit<PositionRow, 'id' | 'lastMovementAt'> & {
  positionId: string;
  mpn: string | null;
};

export const toPendingPutaway = (row: PendingRow): PendingPutaway => ({
  positionId: row.positionId,
  materialId: row.materialId,
  itemName: row.itemName,
  materialCode: row.materialCode,
  mpn: row.mpn,
  binId: row.binId,
  binCode: row.binCode,
  warehouseId: row.warehouseId,
  lotId: row.lotId,
  lotCode: row.lotCode,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  qualityState: row.qualityState,
  lotKind: row.lotKind,
  ownerOrgId: row.ownerOrgId,
  ownerProjectId: row.ownerProjectId,
  quantity: row.quantity,
  firstReceivedAt: row.firstReceivedAt?.toISOString() ?? null,
});
