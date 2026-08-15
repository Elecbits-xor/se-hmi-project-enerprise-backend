import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createOrganizationsRepository } from './organizations.repository.js';
import type {
  ListOrganizationsQuery,
  UpdateOrgProfileInput,
} from './organizations.schema.js';
import { createOrganizationsService } from './organizations.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createOrganizationsService({ repo: createOrganizationsRepository(req.db) });

/**
 * HTTP layer for platform organization administration. The route chain has authenticated
 * the caller, loaded their platform membership (the god-mode gate), and validated the
 * query — so here we just delegate.
 */
export const organizationsController = {
  listOrganizations: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    // Parsed + defaulted by validateQuery (see the route).
    const query: ListOrganizationsQuery = res.locals.query;
    res.json(await service(req).listOrganizations(query));
  },

  // Own-org profile: scoped by the caller's membership orgId (set by loadMembership from
  // the path), never a client-supplied field — so a caller only ever reads/writes their own.
  getOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).getOrgProfile(req.membership.orgId));
  },

  updateOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const patch: UpdateOrgProfileInput = req.body;
    res.json(await service(req).updateOrgProfile(req.membership.orgId, patch));
  },
};
