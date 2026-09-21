import type { UomWithNames } from './uom.repository.js';
import type { Uom } from './uom.types.js';

/**
 * Row -> response mapper for the UOM master. Pure, no I/O, so the service stays rules +
 * orchestration. The return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */

/**
 * A membership id + its joined name, collapsed into the one nullable object the response carries.
 * The ID is what decides whether there is a person at all: the name is joined and independently
 * nullable, so keying off it would erase a creator who simply never set a full name.
 */
const toMembershipRef = (
  membershipId: string | null,
  name: string | null,
): { id: string; name: string | null } | null =>
  membershipId ? { id: membershipId, name } : null;

export const toUom = (row: UomWithNames): Uom => ({
  id: row.id,
  orgId: row.orgId,
  code: row.code,
  name: row.name,
  symbol: row.symbol,
  category: row.category,
  description: row.description,
  status: row.status,
  createdByMembership: toMembershipRef(row.createdByMembershipId, row.createdByName),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
