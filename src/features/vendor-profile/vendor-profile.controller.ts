import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createVendorProfileRepository } from './vendor-profile.repository.js';
import type {
  CreateVendorProfileInput,
  UpdateVendorProfileInput,
} from './vendor-profile.schema.js';
import { createVendorProfileService } from './vendor-profile.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createVendorProfileService({ repo: createVendorProfileRepository(req.db) });

/**
 * HTTP layer for the vendor profile. `authenticate` + `loadMembership` ran, so the caller's
 * org (the profile's scope) and membership come from `req.membership` — never the body.
 */
export const vendorProfileController = {
  // Create is owner-only (a company-level action); requireRole ran on the route.
  create: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const input: CreateVendorProfileInput = req.body;
    const result = await service(req).create(
      req.membership.orgId,
      req.membership.membershipId,
      input,
    );
    res.status(201).json(result);
  },

  get: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    res.json(await service(req).get(req.membership.orgId));
  },

  // Update is owner-only; requireRole ran on the route.
  update: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const input: UpdateVendorProfileInput = req.body;
    res.json(await service(req).update(req.membership.orgId, input));
  },
};
