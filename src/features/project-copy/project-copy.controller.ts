import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createProjectCopyRepository } from './project-copy.repository.js';
import { createProjectCopyService } from './project-copy.service.js';

/** Composition root: the copy service, plus the RFQ service whose share gate it reuses rather
 *  than re-deriving — that gate already checks the recipient row AND the live relationship. */
const service = (req: Request) =>
  createProjectCopyService({
    repo: createProjectCopyRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    log: req.log,
  });

/**
 * HTTP layer for the project copy (vendor side).
 *
 * Mounted on the vendor tree because that is where the RFQ arrives and where the button lives —
 * even though the project it creates belongs to the caller's CUSTOMER portal.
 */
export const projectCopyController = {
  copyProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const result = await service(req).copyProject({
      vendorOrgId: req.membership.orgId,
      membershipId: req.membership.membershipId,
      projectId,
    });

    req.log.info(
      {
        orgId: req.membership.orgId,
        originProjectId: projectId,
        copyProjectId: result.copyProjectId,
        linkId: result.linkId,
        type: result.type,
      },
      'project copied for onward sourcing',
    );

    res.status(201).json(result);
  },
};
