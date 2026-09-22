import type { UomCategory } from '../../shared/constants/constants.js';
import type { UomCountRow, UomWithNames } from './uom.repository.js';
import type { Uom, UomCounts } from './uom.types.js';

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

/**
 * The grouped (status, category) buckets folded into the summary the list response carries.
 *
 * `categories` counts DISTINCT categories in use, which is why a Set is needed rather than a sum:
 * the same category appears in one bucket per status, so adding the buckets up would count a
 * category twice as soon as it holds both an active and a retired unit.
 */
export const toUomCounts = (rows: UomCountRow[]): UomCounts => {
  const categories = new Set<UomCategory>();

  let total = 0;
  let active = 0;
  let disabled = 0;

  for (const row of rows) {
    total += row.count;
    categories.add(row.category);

    // Each status is matched by name rather than one branch with an `else`: a third status is
    // already anticipated (see UOM_STATUSES), and it must fall out of both tallies rather than be
    // silently counted as disabled. `total` still includes it, which is the truthful answer.
    if (row.status === 'active') active += row.count;
    else if (row.status === 'disabled') disabled += row.count;
  }

  return { total, active, disabled, categories: categories.size };
};
