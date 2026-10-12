import createError from 'http-errors';
import {
  toCustomerRelationship,
  toVendorDetail,
  toVendorFromParts,
  toVendorRelationship,
} from './relationships.dto.js';
import type { RelationshipsRepository } from './relationships.repository.js';
import type {
  CustomerList,
  ListPartnersQuery,
  VendorDetail,
  VendorList,
  VendorRelationship,
} from './relationships.schema.js';

/**
 * Customer<->vendor relationship business logic: each face's view of its partners (a
 * customer's vendors, a vendor's customers) and removing a link. Scoped by the caller's org,
 * which side of the link it sits on being decided by the tree the route was mounted under.
 *
 * Forming a link is not here — a relationship only comes into existence when a partner
 * invite is accepted, in the same transaction that closes the invite (features/org-invites).
 *
 * Dependencies injected (the controller binds the repo to the request db), so the service
 * stays pure orchestration.
 */
export const createRelationshipsService = (deps: { repo: RelationshipsRepository }) => {
  const { repo } = deps;

  /** A page of the customer's live vendors (search / paging), by link date. */
  const listVendors = async (
    customerOrgId: string,
    query: ListPartnersQuery,
  ): Promise<VendorList> => {
    const { search, status, sort, limit, offset } = query;
    const { rows, total } = await repo.listPartners({
      orgId: customerOrgId,
      partnerSide: 'vendor',
      search,
      status,
      sort,
      limit,
      offset,
    });
    return {
      vendors: rows.map(toVendorRelationship),
      pagination: { total, limit, offset },
    };
  };

  /** The mirror: a page of the vendor's customers. Same links, read from the other end — so
   *  a customer only appears here once the vendor accepted (or was accepted by) the invite. */
  const listCustomers = async (
    vendorOrgId: string,
    query: ListPartnersQuery,
  ): Promise<CustomerList> => {
    const { search, status, projects, sort, limit, offset } = query;
    const { rows, total } = await repo.listPartners({
      orgId: vendorOrgId,
      partnerSide: 'customer',
      search,
      status,
      projects,
      sort,
      limit,
      offset,
    });
    return {
      customers: rows.map(toCustomerRelationship),
      pagination: { total, limit, offset },
    };
  };

  /** Soft-delete a vendor link (status -> 'removed'), returning the updated vendor. 404 if
   *  not theirs/absent; 409 if it's already removed. */
  const removeVendor = async (
    customerOrgId: string,
    id: string,
  ): Promise<VendorRelationship> => {
    const outcome = await repo.removeVendor(customerOrgId, id);
    if ('ok' in outcome) return toVendorFromParts(outcome.vendor, outcome.rel);
    if (outcome.reason === 'not_found') throw createError(404, 'Vendor not found');
    if (outcome.reason === 'protected') {
      throw createError(403, 'The default vendor cannot be removed', {
        code: 'CANNOT_REMOVE_PLATFORM_VENDOR',
      });
    }
    throw createError(409, 'This vendor is already removed', {
      code: 'VENDOR_ALREADY_REMOVED',
    });
  };

  /** One of the customer's vendors in detail (public basics, services, KYC + relationship state,
   *  certificate statuses). 404 if the caller has no link to that vendor. */
  const getVendorDetail = async (
    customerOrgId: string,
    vendorOrgId: string,
  ): Promise<VendorDetail> => {
    const parts = await repo.getVendorDetail(customerOrgId, vendorOrgId);
    if (!parts) throw createError(404, 'Vendor not found');
    return toVendorDetail(parts);
  };

  return { listVendors, listCustomers, removeVendor, getVendorDetail };
};

export type RelationshipsService = ReturnType<typeof createRelationshipsService>;
