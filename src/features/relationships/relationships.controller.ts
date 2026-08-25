import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRelationshipsRepository } from './relationships.repository.js';
import type { ListPartnersQuery } from './relationships.schema.js';
import { createRelationshipsService } from './relationships.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createRelationshipsService({ repo: createRelationshipsRepository(req.db) });

/** The caller's own org, from the membership `loadMembership` resolved — never a client
 *  field, so a caller only ever reads its own side of its own links. */
const callerOrgId = (req: Request): string => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return req.membership.orgId;
};

/**
 * HTTP layer for customer<->vendor relationships. The route chain has authenticated the
 * caller, loaded their membership (the org scope), and validated the query — so here we
 * just read the caller's org from the membership and delegate. Which side of the link the
 * caller sits on comes from the tree the handler was mounted under, not from the request.
 */
export const relationshipsController = {
  listVendors: async (req: Request, res: Response): Promise<void> => {
    const query: ListPartnersQuery = res.locals.query;
    res.json(await service(req).listVendors(callerOrgId(req), query));
  },

  listCustomers: async (req: Request, res: Response): Promise<void> => {
    const query: ListPartnersQuery = res.locals.query;
    res.json(await service(req).listCustomers(callerOrgId(req), query));
  },

  removeVendor: async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid vendor id');
    res.json(await service(req).removeVendor(callerOrgId(req), id));
  },

  getVendorDetail: async (req: Request, res: Response): Promise<void> => {
    const { vendorOrgId } = req.params;
    if (!isUuid(vendorOrgId)) throw createError(400, 'Invalid vendor id');
    res.json(await service(req).getVendorDetail(callerOrgId(req), vendorOrgId));
  },
};
