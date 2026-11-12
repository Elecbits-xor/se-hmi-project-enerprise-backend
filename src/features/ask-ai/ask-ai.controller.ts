import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createAskAiRepository } from './ask-ai.repository.js';
import type { SetProjectAskAiInput } from './ask-ai.schema.js';
import { createAskAiService } from './ask-ai.service.js';

/** Composition root: the Xoro service over request-scoped repositories, with the project-copy
 *  repository's lookup of who Elecbits is. */
const service = (req: Request) =>
  createAskAiService({
    db: req.db,
    repo: createAskAiRepository(req.db),
    elecbits: createProjectCopyRepository(req.db),
    log: req.log,
  });

/**
 * HTTP layer for Xoro per project: the switch on the vendor tree, where loadMembership resolved
 * the caller's own org from the path, and the signed-in user's list on the neutral tree.
 */
export const askAiController = {
  setForProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');
    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
    const data: SetProjectAskAiInput = req.body;
    res.json(
      await service(req).setForProject(
        {
          callerOrgId: req.membership.orgId,
          membershipId: req.membership.membershipId,
          projectId,
        },
        data.enabled,
      ),
    );
  },

  // The user comes from the verified token, never the request, so the list is only ever theirs.
  listMyProjects: async (req: Request, res: Response): Promise<void> => {
    if (!req.auth) throw createError(401, 'Not authenticated');
    res.json(await service(req).listEnabledProjects(req.auth.userId));
  },
};
