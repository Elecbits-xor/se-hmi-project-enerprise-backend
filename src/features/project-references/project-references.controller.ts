import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createProjectReferenceRepository } from './project-references.repository.js';
import type { CreateProjectReferenceInput } from './project-references.schema.js';
import { createProjectReferenceService } from './project-references.service.js';

/**
 * HTTP layer for project references (org-scoped, authenticated). The route chain has
 * authenticated the caller and loaded their membership; here we read the resolved context and
 * delegate. This is the composition root: the service is wired with a repo bound to the
 * request's db.
 */
const service = (req: Request) =>
  createProjectReferenceService({ repo: createProjectReferenceRepository(req.db) });

/** `:projectId` is in the path on every route here, so it is validated in one place. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

export const projectReferenceController = {
  /** Every project linked to this one, from both ends. */
  list: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    res.json(
      await service(req).listForProject(
        { orgId: req.membership.orgId },
        projectIdOf(req),
      ),
    );
  },

  /** Link this project to another the caller owns. */
  create: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateProjectReferenceInput = req.body;
    const result = await service(req).addReference(
      { orgId: req.membership.orgId, membershipId: req.membership.membershipId },
      { projectId: projectIdOf(req), ...data },
    );

    res.status(201).json(result);
  },

  /** Remove a link this org made. */
  remove: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { referenceId } = req.params;
    if (!isUuid(referenceId)) throw createError(400, 'Invalid link id');

    // The project in the path is not re-checked: the reference is removed by its own id, scoped
    // to the caller's org, so a mismatched project id cannot delete anything it should not.
    await service(req).removeReference({ orgId: req.membership.orgId }, referenceId);

    res.status(204).send();
  },
};
