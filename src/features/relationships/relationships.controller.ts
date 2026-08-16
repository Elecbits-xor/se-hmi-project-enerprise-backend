import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createRelationshipsRepository } from './relationships.repository.js';
import type { ListVendorsQuery } from './relationships.schema.js';
import { createRelationshipsService } from './relationships.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createRelationshipsService({ repo: createRelationshipsRepository(req.db) });

/**
 * HTTP layer for customer<->vendor relationships. The route chain has authenticated the
 * caller, loaded their membership (the org scope), and validated the query — so here we
 * just read the caller's org from the membership and delegate.
 */
export const relationshipsController = {
  listVendors: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // The customer side of the link is always the caller's own org (from loadMembership),
    // never a client field — so a caller only ever sees its own vendors.
    const query: ListVendorsQuery = res.locals.query;
    res.json(await service(req).listVendors(req.membership.orgId, query));
  },
};
