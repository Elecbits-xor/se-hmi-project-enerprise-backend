import type { Request, Response } from 'express';
import createError from 'http-errors';
import type { CreateProjectInput } from './component-sourcing.schema.js';
import { createComponentSourcingService } from './component-sourcing.service.js';

/**
 * HTTP layer for component sourcing. The route chain has already authenticated
 * the caller, loaded their membership, validated the body, and gated the role —
 * so here we just read the context and delegate.
 */
const service = () => createComponentSourcingService();

export const componentSourcingController = {
  createProject: (req: Request, res: Response): void => {
    // Guaranteed present by authenticate + loadMembership earlier in the chain.
    if (!req.auth || !req.membership) throw createError(401, 'Not authenticated');

    const data: CreateProjectInput = req.body;

    const project = service().createProject(data, {
      orgId: req.membership.orgId,
      userId: req.auth.userId,
    });

    res.status(201).json(project);
  },
};
