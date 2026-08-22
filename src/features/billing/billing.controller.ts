import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createBillingRepository } from './billing.repository.js';
import type {
  CreateAddressInput,
  CreateBillingProfileInput,
  ListAddressesQuery,
  UpdateAddressInput,
  UpdateBillingProfileInput,
} from './billing.schema.js';
import { createBillingService } from './billing.service.js';

/**
 * HTTP layer for billing profiles + shipping addresses (org-scoped, authenticated). The
 * route chain has authenticated the caller and loaded their membership; this composition
 * root wires the service with the repo bound to the request db.
 */
const service = (req: Request) =>
  createBillingService({ repo: createBillingRepository(req.db) });

export const billingController = {
  // --- Billing profiles -----------------------------------------------------

  createBillingProfile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateBillingProfileInput = req.body;
    const result = await service(req).createBillingProfile(req.membership.orgId, data);
    res.status(201).json(result);
  },

  listBillingProfiles: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    res.json(await service(req).listBillingProfiles(req.membership.orgId));
  },

  getBillingProfile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid billing profile id');

    res.json(await service(req).getBillingProfile(req.membership.orgId, id));
  },

  updateBillingProfile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid billing profile id');

    const data: UpdateBillingProfileInput = req.body;
    res.json(await service(req).updateBillingProfile(req.membership.orgId, id, data));
  },

  deleteBillingProfile: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid billing profile id');

    await service(req).deleteBillingProfile(req.membership.orgId, id);
    res.status(204).send();
  },

  // --- Shipping addresses ---------------------------------------------------

  createAddress: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateAddressInput = req.body;
    const result = await service(req).createAddress(req.membership.orgId, data);
    res.status(201).json(result);
  },

  listAddresses: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Parsed + optional `type` filter from validateQuery (see the route).
    const { type }: ListAddressesQuery = res.locals.query;
    res.json(await service(req).listAddresses(req.membership.orgId, type));
  },

  getAddress: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid address id');

    res.json(await service(req).getAddress(req.membership.orgId, id));
  },

  updateAddress: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid address id');

    const data: UpdateAddressInput = req.body;
    res.json(await service(req).updateAddress(req.membership.orgId, id, data));
  },

  deleteAddress: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid address id');

    await service(req).deleteAddress(req.membership.orgId, id);
    res.status(204).send();
  },
};
