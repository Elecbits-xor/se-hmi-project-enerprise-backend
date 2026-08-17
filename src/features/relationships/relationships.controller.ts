import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { SignupInput } from '../auth/auth.schema.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRelationshipsRepository } from './relationships.repository.js';
import type {
  AddVendorInput,
  ListSentInvitesQuery,
  ListVendorsQuery,
} from './relationships.schema.js';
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

  addVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const input: AddVendorInput = req.body;
    const result = await service(req).addVendor(
      {
        customerOrgId: req.membership.orgId,
        invitedByMembershipId: req.membership.membershipId,
      },
      input,
    );
    // Ambiguous isn't an error — it's a "pick one and resend" — but 409 is the right status
    // for it (a conflict the caller resolves); linked/invited are creations.
    res.status(result.outcome === 'ambiguous' ? 409 : 201).json(result);
  },

  listInvites: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const query: ListSentInvitesQuery = res.locals.query;
    res.json(await service(req).listSentInvites(req.membership.orgId, query));
  },

  revokeInvite: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid invite id');
    res.json(await service(req).revokeInvite(req.membership.orgId, id));
  },

  removeVendor: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid vendor id');
    res.json(await service(req).removeVendor(req.membership.orgId, id));
  },

  // Public (token-based) — the invited vendor previews the invite before onboarding.
  previewInvite: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).previewOnboardingInvite(req.params.token));
  },

  // Public (token-based) — the invited vendor signs up, creating their org + the relationship.
  onboardingSignup: async (req: Request, res: Response): Promise<void> => {
    const data: SignupInput = req.body;
    res.status(201).json(await service(req).onboardingSignup(req.params.token, data));
  },
};
