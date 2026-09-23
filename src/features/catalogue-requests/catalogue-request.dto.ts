import type { PortalType } from '../../shared/constants/constants.js';
import type { CatalogueRequestWithNames } from './catalogue-request.repository.js';
import type { CatalogueRequest } from './catalogue-request.types.js';

/**
 * Row -> response mapper for catalogue requests. Pure, no I/O, so the service stays rules +
 * orchestration. The return type is the Zod-inferred DTO, which is what makes a schema change fail
 * to compile here until the mapper follows it.
 */

/**
 * A membership id + its joined name and face, collapsed into the one nullable object the response
 * carries. The ID decides whether there is a person at all: the name is joined and independently
 * nullable, so keying off it would erase someone who simply never set a full name.
 */
const toPersonRef = (
  membershipId: string | null,
  name: string | null,
  portalType: PortalType | null,
): { membershipId: string; name: string | null; portalType: PortalType } | null =>
  membershipId && portalType ? { membershipId, name, portalType } : null;

export const toCatalogueRequest = (row: CatalogueRequestWithNames): CatalogueRequest => ({
  id: row.id,
  kind: row.kind,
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
  /**
   * What the request became, whichever list it was for — both halves come from LEFT joins, and the
   * table's CHECK guarantees exactly one is set once approved. Flattened to one field so a client
   * reads `created.code` without branching on `kind` to find it.
   */
  created:
    row.uomId && row.uomCode
      ? { id: row.uomId, code: row.uomCode }
      : row.packagingId && row.packagingCode
        ? { id: row.packagingId, code: row.packagingCode }
        : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
