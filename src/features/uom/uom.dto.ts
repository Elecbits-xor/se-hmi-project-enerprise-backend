import type { UomRow } from '../../db/schema/index.js';
import type { PortalType, UomCategory } from '../../shared/constants/constants.js';
import type { UomCountRow } from './uom.repository.js';
import type { UomRequestWithNames } from './uom.request.repository.js';
import type { Uom, UomCounts, UomRequest } from './uom.types.js';

/**
 * Row -> response mappers for the UOM list and requests. Pure, no I/O, so the services stay rules +
 * orchestration. Each return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */

export const toUom = (row: UomRow): Uom => ({
  id: row.id,
  code: row.code,
  name: row.name,
  symbol: row.symbol,
  category: row.category,
  description: row.description,
  status: row.status,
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

/**
 * A membership id + its joined name and face, collapsed into the one nullable object the response
 * carries. The ID decides whether there is a person at all: the name is joined and independently
 * nullable, so keying off it would erase someone who simply never set a full name. The face comes
 * from the same joined membership, so it is present whenever the id is.
 */
const toPersonRef = (
  membershipId: string | null,
  name: string | null,
  portalType: PortalType | null,
): { membershipId: string; name: string | null; portalType: PortalType } | null =>
  membershipId && portalType ? { membershipId, name, portalType } : null;

export const toUomRequest = (row: UomRequestWithNames): UomRequest => ({
  id: row.id,
  org: { id: row.orgId, name: row.orgName },
  requestedBy: toPersonRef(
    row.requestedByMembershipId,
    row.requestedByName,
    row.requestedByPortalType,
  ),
  name: row.name,
  symbol: row.symbol,
  category: row.category,
  reason: row.reason,
  status: row.status,
  reviewedBy: toPersonRef(
    row.reviewedByMembershipId,
    row.reviewedByName,
    row.reviewedByPortalType,
  ),
  reviewedAt: row.reviewedAt?.toISOString() ?? null,
  rejectReason: row.rejectReason,
  // The code comes from a LEFT join; both halves are present exactly when the request was approved.
  uom: row.uomId && row.uomCode ? { id: row.uomId, code: row.uomCode } : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
