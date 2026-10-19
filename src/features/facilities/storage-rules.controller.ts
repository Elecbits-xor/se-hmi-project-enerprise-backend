import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createStorageRulesRepository } from './storage-rules.repository.js';
import type {
  ListStorageRulesQuery,
  PutawaySuggestionsQuery,
  SetStorageRulesInput,
} from './storage-rules.schema.js';
import { createStorageRulesService } from './storage-rules.service.js';

/** Composition root: build the storage rules service with a request-scoped repository. */
const service = (req: Request) =>
  createStorageRulesService({
    repo: createStorageRulesRepository(req.db),
    db: req.db,
    log: req.log,
  });

/** The caller's resolved org + membership, or a 403. */
const context = (req: Request): { orgId: string; membershipId: string } => {
  if (!req.membership) throw createError(403, 'No organization membership');
  return { orgId: req.membership.orgId, membershipId: req.membership.membershipId };
};

/**
 * HTTP layer for storage category rules. The route chain has already authenticated the caller,
 * loaded their membership and validated the body or query.
 */
export const storageRulesController = {
  list: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed by validateQuery (see the route).
    const query: ListStorageRulesQuery = res.locals.query;
    res.json(await service(req).list(orgId, query));
  },

  set: async (req: Request, res: Response): Promise<void> => {
    const { orgId, membershipId } = context(req);
    const data: SetStorageRulesInput = req.body;
    res.json(await service(req).set(orgId, data, membershipId));
  },

  preview: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    const data: SetStorageRulesInput = req.body;
    res.json(await service(req).preview(orgId, data));
  },

  putawaySuggestions: async (req: Request, res: Response): Promise<void> => {
    const { orgId } = context(req);
    // Parsed by validateQuery (see the route).
    const query: PutawaySuggestionsQuery = res.locals.query;
    res.json(await service(req).suggestPutaway(orgId, query));
  },
};
