import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createAssemblyRepository } from './assembly.repository.js';
import type { CreateAssemblyProjectInput } from './assembly.schema.js';
import { createAssemblyService } from './assembly.service.js';

/** Composition root: build the assembly service with a request-scoped repository. */
const service = (req: Request) =>
  createAssemblyService({ repo: createAssemblyRepository(req.db) });

/**
 * HTTP layer for assembly projects. The route chain has already authenticated the
 * caller, loaded their membership, and validated the body — so here we read the
 * resolved context and delegate.
 */
export const assemblyController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateAssemblyProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  /**
   * Platform (god-mode) variant: create an assembly project FOR the customer org named in the
   * path. The route confirmed the caller is platform staff and that the org exists
   * (loadTargetOrg); the project is owned by that customer org but attributed to the acting
   * admin's membership for provenance. Reuses the same createProject as the customer.
   */
  createProjectForOrg: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No platform membership');

    const { orgId } = req.params;
    const data: CreateAssemblyProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId,
      membershipId: req.membership.membershipId,
    });

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getProject(req.membership.orgId, id));
  },
};
