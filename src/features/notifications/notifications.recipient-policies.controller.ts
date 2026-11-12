import type { Request, Response } from 'express';
import createError from 'http-errors';
import { createRecipientPoliciesRepository } from './notifications.recipient-policies.repository.js';
import { createRecipientPoliciesService } from './notifications.recipient-policies.service.js';
import type { UpdateRecipientPoliciesInput } from './notifications.types.js';

/** Composition root: the recipient policies service over the request-scoped DB. */
const service = (req: Request) =>
  createRecipientPoliciesService({
    repo: createRecipientPoliciesRepository(req.db),
    log: req.log,
  });

export const recipientPoliciesController = {
  get: async (req: Request, res: Response): Promise<void> => {
    res.json(await service(req).get());
  },

  update: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');
    const data: UpdateRecipientPoliciesInput = req.body;
    res.json(await service(req).update(data, req.membership.membershipId));
  },
};
