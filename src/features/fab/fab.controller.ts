import {
  createProjectReferenceRepository,
  createProjectReferenceService,
} from '../project-references/index.js';
import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createFabQuoteRepository } from './fab.quote.repository.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createFabQuoteService } from './fab.quote.service.js';
import { createPoPiRepository } from '../po-pi/po-pi.repository.js';
import { createProjectCopyRepository } from '../project-copy/project-copy.repository.js';
import { createProjectCopyService } from '../project-copy/project-copy.service.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createFabRepository } from './fab.repository.js';
import type { CreateFabProjectInput } from './fab.schema.js';
import { createFabService } from './fab.service.js';
import { creatorMembershipId } from '../../middleware/authorize.js';

/**
 * Composition root: build the fab service with request-scoped repositories. The quote and
 * sourcing services take `req.log` so every vendor and S3 call is traceable to the request
 * that made it.
 */
const service = (req: Request) => {
  const rfq = createRfqService({ repo: createRfqRepository(req.db) });
  return createFabService({
    repo: createFabRepository(req.db),
    quoteSheets: createFabQuoteRepository(req.db),
    quotes: createFabQuoteService({
      repo: createFabQuoteRepository(req.db),
      log: req.log,
      rfq,
      poPi: createPoPiRepository(req.db),
      uoms: createUomRepository(req.db),
      packagings: createPackagingRepository(req.db),
      projects: createFabRepository(req.db),
    }),
    sourcing: createProjectCopyService({
      repo: createProjectCopyRepository(req.db),
      rfq,
      log: req.log,
    }),
    references: createProjectReferenceService({
      repo: createProjectReferenceRepository(req.db),
    }),
  });
};

/**
 * HTTP layer for fabrication projects. The route chain has already authenticated the
 * caller, loaded their membership, and validated the body — so here we read the resolved
 * context and delegate.
 */
export const fabController = {
  createProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const data: CreateFabProjectInput = req.body;
    const project = await service(req).createProject(data, {
      orgId: req.membership.orgId,
      membershipId: creatorMembershipId(req),
    });

    req.log.info(
      {
        orgId: req.membership.orgId,
        projectId: project.id,
        baseMaterial: project.baseMaterial,
        pcbQuantity: project.pcbQuantity,
      },
      'fab project created',
    );

    res.status(201).json(project);
  },

  getProject: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No organization membership');

    const { id } = req.params;
    if (!isUuid(id)) throw createError(400, 'Invalid project id');

    res.json(await service(req).getOwnProject(req.membership.orgId, id));
  },
};
