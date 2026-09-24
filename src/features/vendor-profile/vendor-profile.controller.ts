import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createVendorProfileRepository } from './vendor-profile.repository.js';
import type {
  CreateVendorProfileInput,
  ListVendorProfilesQuery,
  RejectVendorProfileInput,
  UpdateVendorProfileInput,
} from './vendor-profile.schema.js';
import { createVendorProfileService } from './vendor-profile.service.js';

/** Composition root: wire the service with the repository bound to the request-scoped db. */
const service = (req: Request) =>
  createVendorProfileService({ repo: createVendorProfileRepository(req.db) });

/**
 * HTTP layer for the vendor profile. The route chain has authenticated the caller, resolved
 * their vendor membership for `:orgId` and required the owner role — so the org scope comes
 * from `req.membership`, never the body, and every handler here is already owner-gated.
 */
export const vendorProfileController = {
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

  update: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const input: UpdateVendorProfileInput = req.body;
    const profile = await service(req).update(req.membership.orgId, input);
    req.log.info(
      { orgId: profile.orgId, vendorProfileId: profile.id },
      'vendor profile resubmitted for review',
    );
    res.json(profile);
  },
};

/** The org under review, from the path. `loadTargetOrg` has already proved it exists. */
const targetOrgId = (req: Request): string => {
  const value = req.params.orgId;
  if (!value) throw createError(400, 'Invalid organization id');
  return value;
};

/**
 * HTTP layer for the platform's review of vendor profiles. Cross-org: the chain has resolved
 * the caller's PLATFORM membership (not a membership of the vendor org), and the org under
 * review is named in the path. That platform membership is the reviewer recorded on a verify.
 */
export const platformVendorProfileController = {
  list: async (req: Request, res: Response): Promise<void> => {
    // Parsed + defaulted by validateQuery (see the route).
    const query: ListVendorProfilesQuery = res.locals.query;
    res.json(await service(req).listForReview(query));
  },

  get: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).getForPlatform(targetOrgId(req)));
  },

  verify: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform access');
    const reviewerMembershipId = req.membership.membershipId;
    const profile = await service(req).decide(targetOrgId(req), {
      kind: 'verify',
      reviewerMembershipId,
    });
    req.log.info(
      { orgId: profile.orgId, vendorProfileId: profile.id, reviewerMembershipId },
      'vendor profile verified',
    );
    res.json(profile);
  },

  reject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform access');
    const reviewerMembershipId = req.membership.membershipId;
    const data: RejectVendorProfileInput = req.body;
    const profile = await service(req).decide(targetOrgId(req), {
      kind: 'reject',
      remark: data.remark,
    });
    req.log.info(
      { orgId: profile.orgId, vendorProfileId: profile.id, reviewerMembershipId },
      'vendor profile rejected',
    );
    res.json(profile);
  },
};
