import { toVendorRelationship } from './relationships.dto.js';
import type { RelationshipsRepository } from './relationships.repository.js';
import type { ListVendorsQuery, VendorList } from './relationships.schema.js';

/**
 * Customer<->vendor relationship business logic. Today: the customer's view of its vendors,
 * paged. Scoped by the caller's org (the customer side of the link). Dependencies injected
 * (the controller binds the repo to the request db), so the service stays pure orchestration.
 */
export const createRelationshipsService = (deps: { repo: RelationshipsRepository }) => {
  const { repo } = deps;

  /** A page of the customer's vendors (search / status / paging), newest-name first. */
  const listVendors = async (
    customerOrgId: string,
    query: ListVendorsQuery,
  ): Promise<VendorList> => {
    const { search, status, limit, offset } = query;
    const { rows, total } = await repo.listVendors({
      customerOrgId,
      search,
      status,
      limit,
      offset,
    });
    return {
      vendors: rows.map(toVendorRelationship),
      pagination: { total, limit, offset },
    };
  };

  return { listVendors };
};

export type RelationshipsService = ReturnType<typeof createRelationshipsService>;
